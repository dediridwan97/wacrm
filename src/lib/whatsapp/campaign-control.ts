// Campaign pause / cancel / duplicate (LabbaikWA parity phase 2).
//
// Status transitions are conditional UPDATEs, so a race with the cron
// tick or a running delivery pass resolves to exactly one winner:
//   pause:     scheduled | sending -> paused
//   cancel:    draft | scheduled | paused -> cancelled
//   resume:    paused -> sending (existing resume route + lease)
//   duplicate: any status -> a fresh draft without recipients
//
// Pausing a sending campaign does not clear the delivery lease: the
// running pass notices `paused` at the next recipient boundary and
// stops, then releases the lease itself. Clearing it here would let a
// resume start while the old pass is still sending — double messages.

import type { SupabaseClient } from '@supabase/supabase-js';
import { BroadcastError } from '@/lib/whatsapp/broadcast-core';

export type CampaignAction = 'pause' | 'cancel' | 'resume' | 'duplicate';

const ALLOWED_FROM: Record<CampaignAction, readonly string[] | null> = {
  pause: ['scheduled', 'sending'],
  cancel: ['draft', 'scheduled', 'paused'],
  resume: ['paused'],
  duplicate: null, // any status may be duplicated into a draft
};

export function canCampaignAction(
  action: CampaignAction,
  status: string,
): boolean {
  const allowed = ALLOWED_FROM[action];
  return allowed === null || allowed.includes(status);
}

async function transition(
  db: SupabaseClient,
  accountId: string,
  broadcastId: string,
  action: 'pause' | 'cancel',
  now: Date,
): Promise<{ status: string }> {
  const from = ALLOWED_FROM[action]!;
  const patch =
    action === 'pause'
      ? { status: 'paused', paused_at: now.toISOString() }
      : {
          status: 'cancelled',
          cancelled_at: now.toISOString(),
          scheduled_at: null,
        };
  const { data, error } = await db
    .from('broadcasts')
    .update({ ...patch, updated_at: now.toISOString() })
    .eq('id', broadcastId)
    .eq('account_id', accountId)
    .in('status', [...from])
    .select('id, status');
  if (error) {
    throw new BroadcastError('internal', `Failed to ${action} campaign`, 500);
  }
  if (!data || data.length === 0) {
    // Distinguish "not yours / gone" from "wrong status".
    const { data: existing } = await db
      .from('broadcasts')
      .select('status')
      .eq('id', broadcastId)
      .eq('account_id', accountId)
      .maybeSingle();
    if (!existing) throw new BroadcastError('not_found', 'Broadcast not found', 404);
    throw new BroadcastError(
      'conflict',
      `Cannot ${action} a campaign in status ${existing.status}`,
      409,
    );
  }
  return { status: patch.status };
}

export function pauseCampaign(
  db: SupabaseClient,
  accountId: string,
  broadcastId: string,
  now: Date = new Date(),
) {
  return transition(db, accountId, broadcastId, 'pause', now);
}

export function cancelCampaign(
  db: SupabaseClient,
  accountId: string,
  broadcastId: string,
  now: Date = new Date(),
) {
  return transition(db, accountId, broadcastId, 'cancel', now);
}

export async function duplicateCampaign(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  broadcastId: string,
): Promise<{ broadcastId: string }> {
  const { data: source, error } = await db
    .from('broadcasts')
    .select(
      'name, template_name, template_language, template_variables, audience_filter, contact_list_id, timezone',
    )
    .eq('id', broadcastId)
    .eq('account_id', accountId)
    .maybeSingle();
  if (error || !source) {
    throw new BroadcastError('not_found', 'Broadcast not found', 404);
  }
  const { data: created, error: insertError } = await db
    .from('broadcasts')
    .insert({
      user_id: userId,
      account_id: accountId,
      name: `${source.name} (salinan)`,
      template_name: source.template_name,
      template_language: source.template_language,
      template_variables: source.template_variables,
      audience_filter: source.audience_filter,
      contact_list_id: source.contact_list_id ?? null,
      timezone: source.timezone ?? 'Asia/Jakarta',
      status: 'draft',
      scheduled_at: null,
      total_recipients: 0,
      sent_count: 0,
      delivered_count: 0,
      read_count: 0,
      replied_count: 0,
      failed_count: 0,
      duplicated_from_id: broadcastId,
    })
    .select('id')
    .single();
  if (insertError || !created) {
    throw new BroadcastError('internal', 'Failed to duplicate campaign', 500);
  }
  return { broadcastId: created.id as string };
}
