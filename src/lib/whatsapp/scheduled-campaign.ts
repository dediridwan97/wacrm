// ============================================================
// Scheduled list campaigns (vertical slice, 2026-12-23).
//
// The dashboard wizard historically created broadcasts from the
// browser tab and drove the send loop itself. A scheduled campaign
// cannot work that way: nobody's tab is open at send time, and the
// opt-in rule for marketing templates must be enforced where a
// modified client cannot skip it. So list campaigns are created
// server-side here, recipients are frozen at schedule time (the same
// template_params pattern migration 038 introduced), and a cron tick
// claims due campaigns and hands them to the existing resume/deliver
// machinery instead of growing a second fan-out loop.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { BroadcastError } from '@/lib/whatsapp/broadcast-core';
import {
  claimBroadcastDelivery,
  planBroadcastResume,
  releaseBroadcastDelivery,
} from '@/lib/whatsapp/broadcast-resume';
import {
  deliverBroadcast,
  finalizeBroadcastStatus,
} from '@/lib/whatsapp/broadcast-core';
import { resolveTemplateRow } from '@/lib/whatsapp/template-body';
import { contactVariableValue } from '@/lib/broadcast-variables';
import { extractTemplateVariables } from '@/lib/whatsapp/template-validators';
import { fetchAllInChunks, fetchAllPages } from '@/lib/supabase/paged-query';
import type { Contact } from '@/types';
import {
  configTransport,
  OPENWA_CAMPAIGN_DISABLED_MESSAGE,
} from '@/lib/whatsapp/transport';

export const DEFAULT_CAMPAIGN_TIMEZONE = 'Asia/Jakarta';
export const MAX_SCHEDULED_RECIPIENTS = 1000;
export const CRON_MAX_CAMPAIGNS_PER_TICK = 5;

export type WhatsappOptInStatus = 'unknown' | 'opted_in' | 'opted_out';

export interface VariableMappingInput {
  type: 'static' | 'field' | 'custom_field';
  value: string;
}

// ------------------------------------------------------------
// Timezone conversion
// ------------------------------------------------------------

/**
 * Offset (ms) of `timeZone` at the instant `date`, i.e. how far the
 * wall clock there is ahead of UTC. Derived from Intl parts so DST
 * zones work too, even though Asia/Jakarta has no DST.
 */
function timeZoneOffsetMs(timeZone: string, date: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? '0');
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') % 24,
    get('minute'),
    get('second')
  );
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/**
 * Convert a wall-clock local time ("2026-12-24T09:00" or with seconds,
 * as an <input type="datetime-local"> produces) in `timeZone` to the
 * UTC instant it denotes. Throws BroadcastError on malformed input or
 * an unknown timezone.
 */
export function zonedLocalTimeToUtc(local: string, timeZone: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(
    local.trim()
  );
  if (!match) {
    throw new BroadcastError(
      'bad_request',
      'scheduled_local must look like 2026-12-24T09:00',
      400
    );
  }
  const [, y, mo, d, h, mi, s] = match;
  const wallAsUtc = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s ?? '0')
  );
  let offset: number;
  try {
    offset = timeZoneOffsetMs(timeZone, new Date(wallAsUtc));
  } catch {
    throw new BroadcastError(
      'bad_request',
      `Unknown timezone: ${timeZone}`,
      400
    );
  }
  // Re-derive the offset at the corrected instant so a DST transition
  // between the two guesses cannot shift the result by an hour.
  const firstGuess = wallAsUtc - offset;
  const refinedOffset = timeZoneOffsetMs(timeZone, new Date(firstGuess));
  return new Date(wallAsUtc - refinedOffset);
}

export interface ScheduleInput {
  scheduledAtUtc: Date;
  timezone: string;
}

/**
 * Accept either an ISO instant (`scheduled_at`) or a wall-clock local
 * time plus timezone (`scheduled_local` + `timezone`, default
 * Asia/Jakarta). The wizard sends the local form so the server, not
 * the browser's timezone, decides what "09:00" means.
 */
export function parseScheduleInput(
  body: Record<string, unknown>,
  now: Date = new Date()
): ScheduleInput {
  const timezone =
    typeof body.timezone === 'string' && body.timezone.trim()
      ? body.timezone.trim()
      : DEFAULT_CAMPAIGN_TIMEZONE;

  let scheduledAtUtc: Date;
  if (typeof body.scheduled_local === 'string' && body.scheduled_local.trim()) {
    scheduledAtUtc = zonedLocalTimeToUtc(body.scheduled_local, timezone);
  } else if (
    typeof body.scheduled_at === 'string' &&
    body.scheduled_at.trim()
  ) {
    scheduledAtUtc = new Date(body.scheduled_at);
    if (Number.isNaN(scheduledAtUtc.getTime())) {
      throw new BroadcastError(
        'bad_request',
        'scheduled_at is not a valid date',
        400
      );
    }
  } else {
    throw new BroadcastError(
      'bad_request',
      'scheduled_local (with timezone) or scheduled_at is required',
      400
    );
  }

  if (scheduledAtUtc.getTime() <= now.getTime()) {
    throw new BroadcastError(
      'bad_request',
      'Scheduled time must be in the future',
      400
    );
  }
  return { scheduledAtUtc, timezone };
}

// ------------------------------------------------------------
// Opt-in filtering and template validation
// ------------------------------------------------------------

export interface OptInFilterResult<T> {
  eligible: T[];
  filteredUnknown: number;
  filteredOptedOut: number;
}

/**
 * Marketing templates may only go to contacts whose WhatsApp opt-in
 * is recorded. Utility/authentication templates tied to a transaction
 * the contact already entered are not filtered here. Filtered counts
 * are reported to the caller, never silently dropped.
 */
export function filterByOptIn<
  T extends { whatsapp_opt_in_status?: string | null },
>(
  contacts: readonly T[],
  templateCategory: string | null | undefined
): OptInFilterResult<T> {
  const category = (templateCategory ?? '').toLowerCase();
  if (category !== 'marketing') {
    return { eligible: [...contacts], filteredUnknown: 0, filteredOptedOut: 0 };
  }
  const eligible: T[] = [];
  let filteredUnknown = 0;
  let filteredOptedOut = 0;
  for (const contact of contacts) {
    if (contact.whatsapp_opt_in_status === 'opted_in') eligible.push(contact);
    else if (contact.whatsapp_opt_in_status === 'opted_out') filteredOptedOut++;
    else filteredUnknown++;
  }
  return { eligible, filteredUnknown, filteredOptedOut };
}

export function assertTemplateApproved(
  template: { status?: string | null } | null,
  templateName: string
): void {
  if (!template) {
    throw new BroadcastError(
      'template_not_found',
      `Template "${templateName}" was not found for this account. Sync templates from Meta first.`,
      400
    );
  }
  if ((template.status ?? '').toUpperCase() !== 'APPROVED') {
    throw new BroadcastError(
      'template_not_approved',
      `Template "${templateName}" is not approved by Meta (status: ${template.status ?? 'unknown'}). Only approved templates can be scheduled.`,
      400
    );
  }
}

// ------------------------------------------------------------
// Report CSV
// ------------------------------------------------------------

export interface ReportRecipientRow {
  contact_name: string | null;
  phone_last4: string | null;
  status: string;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  replied_at: string | null;
  error_message: string | null;
}

function csvField(value: string | null | undefined): string {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

/**
 * Per-recipient report. Phone numbers are masked to the last 4 digits:
 * the report is for reconciling delivery, and a full-number export is
 * exactly the file that should not travel around in chat apps.
 */
export function buildBroadcastReportCsv(
  rows: readonly ReportRecipientRow[]
): string {
  const header = [
    'contact_name',
    'phone_last4',
    'status',
    'sent_at',
    'delivered_at',
    'read_at',
    'replied_at',
    'error_message',
  ];
  const lines = [header.map(csvField).join(',')];
  for (const row of rows) {
    lines.push(
      [
        row.contact_name,
        row.phone_last4,
        row.status,
        row.sent_at,
        row.delivered_at,
        row.read_at,
        row.replied_at,
        row.error_message,
      ]
        .map(csvField)
        .join(',')
    );
  }
  return lines.join('\n') + '\n';
}

export function phoneLast4(phone: string | null | undefined): string | null {
  const digits = String(phone ?? '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
}

// ------------------------------------------------------------
// Campaign creation
// ------------------------------------------------------------

export interface CreateScheduledCampaignInput {
  name: string;
  templateName: string;
  templateLanguage?: string | null;
  contactListId: string;
  variables?: Record<string, VariableMappingInput>;
  headerMediaUrl?: string | null;
  /** Null means send now (status sending, delivered by the caller). */
  schedule: ScheduleInput | null;
}

export interface CreatedScheduledCampaign {
  broadcastId: string;
  status: 'scheduled' | 'sending';
  scheduledAt: string | null;
  timezone: string;
  totalRecipients: number;
  filteredUnknown: number;
  filteredOptedOut: number;
}

type ContactRow = Contact & { whatsapp_opt_in_status?: string | null };

async function fetchListContacts(
  db: SupabaseClient,
  accountId: string,
  contactListId: string
): Promise<ContactRow[]> {
  const { data: list, error: listError } = await db
    .from('contact_lists')
    .select('id')
    .eq('id', contactListId)
    .eq('account_id', accountId)
    .maybeSingle();
  if (listError || !list) {
    throw new BroadcastError('not_found', 'Contact list not found', 404);
  }

  const members = await fetchAllPages<{ contact_id: string }>((from, to) =>
    db
      .from('contact_list_members')
      .select('contact_id')
      .eq('account_id', accountId)
      .eq('list_id', contactListId)
      .order('contact_id')
      .range(from, to)
  );
  const ids = members.map((m) => m.contact_id);
  if (ids.length === 0) return [];

  const contacts = await fetchAllInChunks<ContactRow, string>(
    ids,
    (slice, from, to) =>
      db
        .from('contacts')
        .select('*')
        .eq('account_id', accountId)
        .in('id', slice)
        .order('id')
        .range(from, to)
  );
  // Preserve list order and drop duplicates defensively; the members
  // primary key already prevents a contact appearing twice.
  const byId = new Map(contacts.map((c) => [c.id, c]));
  const seen = new Set<string>();
  const ordered: ContactRow[] = [];
  for (const id of ids) {
    const contact = byId.get(id);
    if (contact && !seen.has(id)) {
      seen.add(id);
      ordered.push(contact);
    }
  }
  return ordered;
}

async function resolveParamsByContact(
  db: SupabaseClient,
  contacts: readonly ContactRow[],
  variables: Record<string, VariableMappingInput>,
  orderedKeys?: readonly string[]
): Promise<Map<string, string[]>> {
  // Template variable order wins when known, so an extra stale mapping
  // key can never shift the frozen params out of alignment.
  const keys = orderedKeys ? [...orderedKeys] : Object.keys(variables).sort((a, b) => {
    const an = Number(a);
    const bn = Number(b);
    if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn;
    return a.localeCompare(b);
  });

  const needsCustom = keys.some((k) => variables[k]?.type === 'custom_field');
  const customIndex = new Map<string, Map<string, string>>();
  if (needsCustom && contacts.length > 0) {
    const rows = await fetchAllInChunks<
      { contact_id: string; custom_field_id: string; value: string | null },
      string
    >(
      contacts.map((c) => c.id),
      (slice, from, to) =>
        db
          .from('contact_custom_values')
          .select('contact_id, custom_field_id, value')
          .in('contact_id', slice)
          .order('id')
          .range(from, to)
    );
    for (const row of rows) {
      const bucket =
        customIndex.get(row.contact_id) ?? new Map<string, string>();
      bucket.set(row.custom_field_id, row.value ?? '');
      customIndex.set(row.contact_id, bucket);
    }
  }

  const out = new Map<string, string[]>();
  for (const contact of contacts) {
    out.set(
      contact.id,
      keys.map((key) => {
        const mapping = variables[key];
        if (!mapping) return '';
        if (mapping.type === 'static') return mapping.value;
        if (mapping.type === 'field') {
          return contactVariableValue(contact, mapping.value) ?? '';
        }
        return customIndex.get(contact.id)?.get(mapping.value) ?? '';
      })
    );
  }
  return out;
}

export interface EmptyVariableReport {
  /** Recipients with at least one empty resolved value. */
  recipients: number;
  /** Variable keys that were empty for at least one recipient. */
  keys: string[];
}

/**
 * Report recipients whose mapped template values resolve empty.
 * Counts and keys only — never names or phone numbers — so the error
 * can be shown in the wizard before anything is scheduled or sent.
 */
export function findEmptyVariableValues(
  keys: readonly string[],
  paramsByContact: ReadonlyMap<string, readonly string[]>
): EmptyVariableReport {
  const emptyKeys = new Set<string>();
  let recipients = 0;
  for (const params of paramsByContact.values()) {
    let hasEmpty = false;
    keys.forEach((key, i) => {
      if (!params[i] || !params[i].trim()) {
        emptyKeys.add(key);
        hasEmpty = true;
      }
    });
    if (hasEmpty) recipients++;
  }
  return { recipients, keys: [...emptyKeys] };
}

/**
 * Every body variable of the template must be mapped and must resolve
 * non-empty for every eligible recipient. A campaign that would ship
 * "Assalamualaikum , ..." to part of the list fails here, before it
 * is scheduled, with the affected count in the message.
 */
export function assertVariableValuesComplete(
  templateBody: string,
  variables: Record<string, VariableMappingInput>,
  paramsByContact: ReadonlyMap<string, readonly string[]>
): void {
  const keys = extractTemplateVariables(templateBody);
  const unmapped = keys.filter((key) => !variables[key]?.value?.trim());
  if (unmapped.length > 0) {
    throw new BroadcastError(
      'variable_unmapped',
      `Template variable(s) ${unmapped.map((k) => `{{${k}}}`).join(', ')} have no mapping yet. Map every variable before scheduling.`,
      400
    );
  }
  const empty = findEmptyVariableValues(keys, paramsByContact);
  if (empty.recipients > 0) {
    throw new BroadcastError(
      'variable_empty',
      `${empty.recipients} recipient(s) have an empty value for variable(s) ${empty.keys.map((k) => `{{${k}}}`).join(', ')}. Complete the contact data or choose another mapping before scheduling.`,
      400
    );
  }
}

/**
 * Create a list campaign server-side: validate the template is
 * APPROVED, resolve the list, enforce opt-in for marketing, freeze
 * recipients with their template params in one transaction.
 * `db` must be the service-role client; every lookup is still scoped
 * by accountId because the caller resolved it from the session.
 */
export async function createScheduledCampaign(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  input: CreateScheduledCampaignInput
): Promise<CreatedScheduledCampaign> {
  const name = input.name.trim();
  if (!name)
    throw new BroadcastError('bad_request', 'Campaign name is required', 400);
  if (!input.templateName) {
    throw new BroadcastError('bad_request', 'template_name is required', 400);
  }
  if (!input.contactListId) {
    throw new BroadcastError('bad_request', 'contact_list_id is required', 400);
  }
  const { data: waConfig } = await db
    .from('whatsapp_config')
    .select('transport')
    .eq('account_id', accountId)
    .maybeSingle();
  if (configTransport(waConfig) === 'openwa') {
    throw new BroadcastError(
      'openwa_campaign_disabled',
      OPENWA_CAMPAIGN_DISABLED_MESSAGE,
      400
    );
  }

  const resolvedTemplate = await resolveTemplateRow(
    db,
    accountId,
    input.templateName,
    input.templateLanguage
  );
  if (resolvedTemplate.malformed) {
    throw new BroadcastError(
      'template_malformed',
      'Template row is malformed locally — run "Sync from Meta" in Settings to repair it before scheduling.',
      500
    );
  }
  assertTemplateApproved(resolvedTemplate.row, input.templateName);
  const template = resolvedTemplate.row!;

  const contacts = await fetchListContacts(db, accountId, input.contactListId);
  if (contacts.length === 0) {
    throw new BroadcastError('bad_request', 'Contact list has no members', 400);
  }

  const { eligible, filteredUnknown, filteredOptedOut } = filterByOptIn(
    contacts,
    template.category
  );
  if (eligible.length === 0) {
    throw new BroadcastError(
      'no_opted_in_recipients',
      'No list member has a recorded WhatsApp opt-in, so a marketing campaign cannot be sent to this list yet.',
      400
    );
  }
  if (eligible.length > MAX_SCHEDULED_RECIPIENTS) {
    throw new BroadcastError(
      'bad_request',
      `A campaign is capped at ${MAX_SCHEDULED_RECIPIENTS} recipients; split larger sends`,
      400
    );
  }

  const variables = input.variables ?? {};
  const paramsByContact = await resolveParamsByContact(db, eligible, variables, extractTemplateVariables(template.body_text));
  assertVariableValuesComplete(template.body_text, variables, paramsByContact);
  const status = input.schedule ? 'scheduled' : 'sending';
  const scheduledAt = input.schedule
    ? input.schedule.scheduledAtUtc.toISOString()
    : new Date().toISOString();
  const timezone = input.schedule?.timezone ?? DEFAULT_CAMPAIGN_TIMEZONE;

  const { data: createdRows, error: createErr } = await db.rpc(
    'create_scheduled_broadcast_with_recipients',
    {
      p_account_id: accountId,
      p_user_id: userId,
      p_name: name,
      p_template_name: input.templateName,
      p_template_language: resolvedTemplate.language,
      p_contact_list_id: input.contactListId,
      p_scheduled_at: scheduledAt,
      p_timezone: timezone,
      p_status: status,
      p_template_variables: variables,
      p_audience_filter: {
        type: 'list',
        contactListId: input.contactListId,
        filteredUnknown,
        filteredOptedOut,
        ...(input.headerMediaUrl
          ? { headerMediaUrl: input.headerMediaUrl }
          : {}),
      },
      p_contact_ids: eligible.map((c) => c.id),
      p_template_params: eligible.map((c) => paramsByContact.get(c.id) ?? []),
    }
  );
  if (createErr || !createdRows || createdRows.length === 0) {
    console.error('[scheduled-campaign] create error:', createErr);
    throw new BroadcastError('internal', 'Failed to create campaign', 500);
  }

  return {
    broadcastId: createdRows[0].broadcast_id as string,
    status,
    scheduledAt: input.schedule ? scheduledAt : null,
    timezone,
    totalRecipients: eligible.length,
    filteredUnknown,
    filteredOptedOut,
  };
}

// ------------------------------------------------------------
// Cron tick
// ------------------------------------------------------------

export interface DueCampaign {
  id: string;
  account_id: string;
  status: string;
}

/**
 * Claim one due campaign. The conditional UPDATE is the lock: it only
 * matches while the campaign is still `scheduled` (or a `sending`
 * campaign whose delivery lock went stale, e.g. a capped pass left
 * pending recipients) and no live delivery lease is held. Two
 * overlapping ticks therefore cannot both win the same campaign.
 */
export async function claimDueCampaign(
  db: SupabaseClient,
  campaign: DueCampaign,
  now: Date = new Date()
): Promise<boolean> {
  const { data, error } = await db
    .from('broadcasts')
    .update({
      status: 'sending',
      delivery_locked_at: now.toISOString(),
      delivery_lease_until: null,
      updated_at: now.toISOString(),
    })
    .eq('id', campaign.id)
    .eq('account_id', campaign.account_id)
    .eq('status', campaign.status)
    .select('id');
  if (error) {
    console.error('[scheduled-campaign] claim failed:', error.message);
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

export interface CronTickResult {
  claimed: number;
  delivered: number;
  failed: number;
  remaining: number;
}

type DeliverFn = typeof deliverBroadcast;

/**
 * One cron tick: find due campaigns across accounts, claim each
 * atomically, re-check the template is still APPROVED, then deliver
 * pending recipients through the existing resume machinery.
 * `deliver` is injectable so tests never touch Meta.
 */
export async function runDueCampaigns(
  db: SupabaseClient,
  now: Date = new Date(),
  deliver: DeliverFn = deliverBroadcast,
  limit: number = CRON_MAX_CAMPAIGNS_PER_TICK
): Promise<CronTickResult> {
  const staleCutoff = new Date(now.getTime() - 30 * 60 * 1000).toISOString();
  const { data: due, error } = await db
    .from('broadcasts')
    .select('id, account_id, status')
    .or(
      `and(status.eq.scheduled,scheduled_at.lte.${now.toISOString()}),` +
        `and(status.eq.sending,scheduled_at.not.is.null,or(delivery_locked_at.is.null,delivery_locked_at.lt.${staleCutoff}))`
    )
    .order('scheduled_at', { ascending: true })
    .limit(limit);
  if (error) {
    throw new BroadcastError(
      'internal',
      `Failed to load due campaigns: ${error.message}`,
      500
    );
  }

  const result: CronTickResult = {
    claimed: 0,
    delivered: 0,
    failed: 0,
    remaining: 0,
  };
  for (const campaign of (due ?? []) as DueCampaign[]) {
    if (!(await claimDueCampaign(db, campaign, now))) continue;
    result.claimed++;

    try {
      // A template can be paused or disabled by Meta between scheduling
      // and send time. Fail the campaign clearly instead of burning
      // per-recipient errors against a dead template.
      const { data: broadcast } = await db
        .from('broadcasts')
        .select('template_name, template_language')
        .eq('id', campaign.id)
        .eq('account_id', campaign.account_id)
        .maybeSingle();
      if (broadcast) {
        const resolved = await resolveTemplateRow(
          db,
          campaign.account_id,
          broadcast.template_name,
          broadcast.template_language
        );
        assertTemplateApproved(resolved.row, broadcast.template_name);
      }

      const { plan, remaining } = await planBroadcastResume(
        db,
        campaign.account_id,
        campaign.id,
        'pending'
      );
      result.remaining += remaining;
      await deliver(db, plan);
      result.delivered++;
    } catch (err) {
      if (err instanceof BroadcastError && err.code === 'nothing_to_resume') {
        await finalizeBroadcastStatus(db, campaign.id).catch(() => {});
        result.delivered++;
      } else if (
        err instanceof BroadcastError &&
        (err.code === 'template_not_approved' ||
          err.code === 'template_not_found')
      ) {
        await db
          .from('broadcasts')
          .update({ status: 'failed', updated_at: new Date().toISOString() })
          .eq('id', campaign.id);
        result.failed++;
      } else {
        console.error(
          '[scheduled-campaign] delivery failed:',
          err instanceof Error ? err.message : err
        );
        await finalizeBroadcastStatus(db, campaign.id).catch(() => {});
        result.failed++;
      }
    } finally {
      await releaseBroadcastDelivery(db, campaign.id).catch(() => {});
    }
  }
  return result;
}

// Re-exported so routes have one import surface for the claim helper
// used by the send-now path.
export { claimBroadcastDelivery };

export interface ScheduleExistingResult {
  broadcastId: string;
  scheduledAt: string;
  timezone: string;
  totalRecipients: number;
  filteredUnknown: number;
  filteredOptedOut: number;
  recipientsFrozen: boolean;
}

/**
 * Schedule a draft (freezing its list audience now) or move the time
 * of an already-scheduled campaign (recipients stay frozen). The
 * conditional status update is what makes a race with the cron tick
 * safe: once the tick claims the campaign into `sending`, scheduling
 * no longer matches and the caller gets a conflict instead of
 * resurrecting a campaign that is already going out.
 */
export async function scheduleExistingCampaign(
  db: SupabaseClient,
  accountId: string,
  broadcastId: string,
  schedule: ScheduleInput,
  overrides: {
    contactListId?: string | null;
    variables?: Record<string, VariableMappingInput>;
  } = {}
): Promise<ScheduleExistingResult> {
  const { data: broadcast, error } = await db
    .from('broadcasts')
    .select('*')
    .eq('id', broadcastId)
    .eq('account_id', accountId)
    .maybeSingle();
  if (error || !broadcast) {
    throw new BroadcastError('not_found', 'Broadcast not found', 404);
  }
  if (!['draft', 'scheduled'].includes(broadcast.status)) {
    throw new BroadcastError(
      'conflict',
      `Only a draft or scheduled campaign can be scheduled (current status: ${broadcast.status})`,
      409
    );
  }

  const resolvedTemplate = await resolveTemplateRow(
    db,
    accountId,
    broadcast.template_name,
    broadcast.template_language
  );
  if (resolvedTemplate.malformed) {
    throw new BroadcastError(
      'template_malformed',
      'Template row is malformed locally',
      500
    );
  }
  assertTemplateApproved(resolvedTemplate.row, broadcast.template_name);
  const template = resolvedTemplate.row!;

  const { count: existingRecipients } = await db
    .from('broadcast_recipients')
    .select('id', { count: 'exact', head: true })
    .eq('broadcast_id', broadcastId);

  let totalRecipients = existingRecipients ?? 0;
  let filteredUnknown = 0;
  let filteredOptedOut = 0;
  let recipientsFrozen = false;

  if (totalRecipients === 0) {
    const audienceFilter =
      broadcast.audience_filter && typeof broadcast.audience_filter === 'object'
        ? (broadcast.audience_filter as Record<string, unknown>)
        : {};
    const contactListId =
      overrides.contactListId ??
      (typeof audienceFilter.contactListId === 'string'
        ? audienceFilter.contactListId
        : null) ??
      broadcast.contact_list_id ??
      null;
    if (!contactListId) {
      throw new BroadcastError(
        'bad_request',
        'contact_list_id is required to schedule a draft without recipients',
        400
      );
    }
    const contacts = await fetchListContacts(db, accountId, contactListId);
    const filtered = filterByOptIn(contacts, template.category);
    filteredUnknown = filtered.filteredUnknown;
    filteredOptedOut = filtered.filteredOptedOut;
    if (filtered.eligible.length === 0) {
      throw new BroadcastError(
        'no_opted_in_recipients',
        'No list member has a recorded WhatsApp opt-in, so a marketing campaign cannot be sent to this list yet.',
        400
      );
    }
    if (filtered.eligible.length > MAX_SCHEDULED_RECIPIENTS) {
      throw new BroadcastError(
        'bad_request',
        `A campaign is capped at ${MAX_SCHEDULED_RECIPIENTS} recipients; split larger sends`,
        400
      );
    }
    const variables =
      overrides.variables ??
      ((broadcast.template_variables ?? {}) as Record<
        string,
        VariableMappingInput
      >);
    const paramsByContact = await resolveParamsByContact(
      db,
      filtered.eligible,
      variables,
      extractTemplateVariables(template.body_text)
    );
    assertVariableValuesComplete(template.body_text, variables, paramsByContact);
    const rows = filtered.eligible.map((contact) => ({
      broadcast_id: broadcastId,
      contact_id: contact.id,
      status: 'pending',
      template_params: paramsByContact.get(contact.id) ?? [],
    }));
    for (let i = 0; i < rows.length; i += 200) {
      const { error: insertError } = await db
        .from('broadcast_recipients')
        .insert(rows.slice(i, i + 200));
      if (insertError) {
        throw new BroadcastError(
          'internal',
          'Failed to freeze recipients',
          500
        );
      }
    }
    totalRecipients = filtered.eligible.length;
    recipientsFrozen = true;

    const { data: updated, error: updateError } = await db
      .from('broadcasts')
      .update({
        status: 'scheduled',
        scheduled_at: schedule.scheduledAtUtc.toISOString(),
        timezone: schedule.timezone,
        contact_list_id: contactListId,
        total_recipients: totalRecipients,
        updated_at: new Date().toISOString(),
      })
      .eq('id', broadcastId)
      .eq('account_id', accountId)
      .in('status', ['draft', 'scheduled'])
      .select('id');
    if (updateError || !updated || updated.length === 0) {
      throw new BroadcastError(
        'conflict',
        'Campaign was claimed or changed; reload and retry',
        409
      );
    }
  } else {
    const { data: updated, error: updateError } = await db
      .from('broadcasts')
      .update({
        status: 'scheduled',
        scheduled_at: schedule.scheduledAtUtc.toISOString(),
        timezone: schedule.timezone,
        updated_at: new Date().toISOString(),
      })
      .eq('id', broadcastId)
      .eq('account_id', accountId)
      .in('status', ['draft', 'scheduled'])
      .select('id');
    if (updateError || !updated || updated.length === 0) {
      throw new BroadcastError(
        'conflict',
        'Campaign was claimed or changed; reload and retry',
        409
      );
    }
  }

  return {
    broadcastId,
    scheduledAt: schedule.scheduledAtUtc.toISOString(),
    timezone: schedule.timezone,
    totalRecipients,
    filteredUnknown,
    filteredOptedOut,
    recipientsFrozen,
  };
}
