import { supabaseAdmin } from './admin-client'
import { isRetryableProviderError } from './generate'
import { AiError } from './types'

/** Backoff antar percobaan: 1, 5, 15, 60, 60 menit (maks 6 percobaan). */
export const RETRY_BACKOFF_MINUTES = [1, 5, 15, 60, 60]
export const MAX_PENDING_ATTEMPTS = 6

export function nextRetryDelayMinutes(attempts: number): number | null {
  if (attempts >= MAX_PENDING_ATTEMPTS) return null
  return RETRY_BACKOFF_MINUTES[Math.min(attempts, RETRY_BACKOFF_MINUTES.length - 1)]
}

export function shouldEnqueueRetry(err: unknown): boolean {
  return isRetryableProviderError(err)
}

type Db = ReturnType<typeof supabaseAdmin>

/** Masukkan antrean retry; dedupe per inbound lewat unique index parsial. */
export async function enqueuePendingReply(
  db: Db,
  args: {
    accountId: string; conversationId: string; contactId: string
    configOwnerUserId: string; inboundMessageId?: string | null
    inboundText?: string | null; error: unknown; now?: Date
  },
): Promise<void> {
  const now = args.now ?? new Date()
  const delay = nextRetryDelayMinutes(0) ?? 1
  const { error } = await db.from('ai_pending_replies').insert({
    account_id: args.accountId,
    conversation_id: args.conversationId,
    contact_id: args.contactId,
    config_owner_user_id: args.configOwnerUserId,
    inbound_message_id: args.inboundMessageId ?? null,
    inbound_text: args.inboundText ?? null,
    attempts: 0,
    next_retry_at: new Date(now.getTime() + delay * 60_000).toISOString(),
    status: 'pending',
    last_error: args.error instanceof AiError
      ? `${args.error.code}:${args.error.providerStatus ?? ''}`.slice(0, 200)
      : String(args.error).slice(0, 200),
  })
  // 23505 = sudah ada antrean aktif untuk inbound ini (dedupe), abaikan.
  if (error && error.code !== '23505') {
    console.error('[ai pending] enqueue failed:', error)
  }
}

export interface PendingRow {
  id: string; account_id: string; conversation_id: string; contact_id: string
  config_owner_user_id: string | null; inbound_message_id: string | null
  inbound_text: string | null; attempts: number; created_at: string
}

/**
 * Proses antrean jatuh tempo. `dispatch` diinjeksi dari auto-reply
 * untuk menghindari circular import; mengembalikan outcome.
 */
export async function processDuePendingReplies(
  dispatch: (row: PendingRow) => Promise<'sent' | 'skipped' | 'failed_retryable' | 'failed'>,
  now: Date = new Date(),
  limit = 20,
): Promise<{ processed: number; sent: number; skipped: number; requeued: number; failed: number }> {
  const db = supabaseAdmin()
  const out = { processed: 0, sent: 0, skipped: 0, requeued: 0, failed: 0 }
  // Baris processing yang macet (cron mati di tengah) dikembalikan.
  await db.from('ai_pending_replies')
    .update({ status: 'pending', updated_at: now.toISOString() })
    .eq('status', 'processing')
    .lt('updated_at', new Date(now.getTime() - 15 * 60_000).toISOString())
  const { data: due, error } = await db
    .from('ai_pending_replies')
    .select('id, account_id, conversation_id, contact_id, config_owner_user_id, inbound_message_id, inbound_text, attempts, created_at')
    .eq('status', 'pending')
    .lte('next_retry_at', now.toISOString())
    .order('next_retry_at', { ascending: true })
    .limit(limit)
  if (error) {
    console.error('[ai pending] load due failed:', error)
    return out
  }
  for (const row of (due ?? []) as PendingRow[]) {
    // Klaim kondisional: hanya satu cron yang memproses baris ini.
    const { data: claimed } = await db.from('ai_pending_replies')
      .update({ status: 'processing', updated_at: now.toISOString() })
      .eq('id', row.id).eq('status', 'pending').select('id')
    if (!claimed || claimed.length === 0) continue
    out.processed++

    // Manusia sudah membalas / mengambil alih sejak antrean dibuat?
    const [{ data: conv }, { data: humanReply }] = await Promise.all([
      db.from('conversations')
        .select('assigned_agent_id, ai_autoreply_disabled, ai_handoff_taken_at')
        .eq('id', row.conversation_id).maybeSingle(),
      db.from('messages').select('id')
        .eq('conversation_id', row.conversation_id)
        .eq('sender_type', 'agent')
        .gt('created_at', row.created_at)
        .limit(1),
    ])
    if (!conv || conv.assigned_agent_id || conv.ai_handoff_taken_at ||
        (humanReply && humanReply.length > 0)) {
      await finish(db, row.id, 'skipped', now)
      out.skipped++
      continue
    }

    let outcome: Awaited<ReturnType<typeof dispatch>>
    try {
      outcome = await dispatch(row)
    } catch {
      outcome = 'failed_retryable'
    }
    if (outcome === 'sent') { await finish(db, row.id, 'done', now); out.sent++ }
    else if (outcome === 'skipped') { await finish(db, row.id, 'skipped', now); out.skipped++ }
    else if (outcome === 'failed') { await finish(db, row.id, 'failed', now); out.failed++ }
    else {
      const attempts = row.attempts + 1
      const delay = nextRetryDelayMinutes(attempts)
      if (delay === null) { await finish(db, row.id, 'failed', now, attempts); out.failed++ }
      else {
        await db.from('ai_pending_replies').update({
          status: 'pending', attempts,
          next_retry_at: new Date(now.getTime() + delay * 60_000).toISOString(),
          updated_at: now.toISOString(),
        }).eq('id', row.id)
        out.requeued++
      }
    }
  }
  return out
}

async function finish(db: Db, id: string, status: string, now: Date, attempts?: number) {
  await db.from('ai_pending_replies').update({
    status, updated_at: now.toISOString(),
    ...(attempts !== undefined ? { attempts } : {}),
  }).eq('id', id)
}

export const BACKFILL_MIN_AGE_MINUTES = 2
export const BACKFILL_WINDOW_HOURS = 24

export function isBackfillCandidate(args: {
  lastMessageAt: string | null; lastSenderType: string | null
  assignedAgentId: string | null; autoreplyDisabled: boolean | null
  handoffTakenAt: string | null; status: string | null; now: Date
}): boolean {
  if (!args.lastMessageAt || args.lastSenderType !== 'customer') return false
  if (args.assignedAgentId || args.autoreplyDisabled || args.handoffTakenAt) return false
  if (args.status === 'closed') return false
  const age = args.now.getTime() - new Date(args.lastMessageAt).getTime()
  return age >= BACKFILL_MIN_AGE_MINUTES * 60_000 &&
    age <= BACKFILL_WINDOW_HOURS * 3_600_000
}

/**
 * Sweep pemulihan: percakapan yang pesan terakhirnya inbound >2 menit
 * (dalam 24 jam), AI autoreply aktif, belum diambil manusia/handoff,
 * dan belum punya antrean -> diantrekan untuk dibalas cron. Menangkap
 * pesan yang hilang saat provider down sebelum antrean retry ada.
 */
export async function backfillUnansweredConversations(
  now: Date = new Date(), limit = 20,
): Promise<{ scanned: number; enqueued: number }> {
  const db = supabaseAdmin()
  const out = { scanned: 0, enqueued: 0 }
  const { data: configs, error: cfgErr } = await db.from('ai_configs')
    .select('account_id, created_by')
    .eq('is_active', true).eq('auto_reply_enabled', true)
  if (cfgErr || !configs?.length) return out
  const ownerByAccount = new Map(configs.map((c) => [c.account_id as string, c.created_by as string | null]))
  const since = new Date(now.getTime() - BACKFILL_WINDOW_HOURS * 3_600_000).toISOString()
  const until = new Date(now.getTime() - BACKFILL_MIN_AGE_MINUTES * 60_000).toISOString()
  const { data: convs, error } = await db.from('conversations')
    .select('id, account_id, contact_id, user_id, status, assigned_agent_id, ai_autoreply_disabled, ai_handoff_taken_at, last_message_at, last_message_text')
    .in('account_id', [...ownerByAccount.keys()])
    .neq('status', 'closed')
    .is('assigned_agent_id', null)
    .eq('ai_autoreply_disabled', false)
    .is('ai_handoff_taken_at', null)
    .gte('last_message_at', since).lte('last_message_at', until)
    .order('last_message_at', { ascending: true })
    .limit(100)
  if (error) { console.error('[ai pending] backfill scan failed:', error); return out }
  for (const conv of convs ?? []) {
    if (out.enqueued >= limit) break
    out.scanned++
    const { data: last } = await db.from('messages')
      .select('id, message_id, sender_type, content_text, created_at')
      .eq('conversation_id', conv.id)
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (!last || !isBackfillCandidate({
      lastMessageAt: last.created_at, lastSenderType: last.sender_type,
      assignedAgentId: conv.assigned_agent_id,
      autoreplyDisabled: conv.ai_autoreply_disabled,
      handoffTakenAt: conv.ai_handoff_taken_at, status: conv.status, now,
    })) continue
    const inboundId = (last.message_id as string | null) ?? (last.id as string)
    // Sudah pernah diantrekan (status apa pun) -> jangan ulang tiap cron.
    const { data: existing } = await db.from('ai_pending_replies')
      .select('id').eq('conversation_id', conv.id)
      .in('inbound_message_id', [inboundId, last.id as string]).limit(1)
    if (existing?.length) continue
    const owner = (conv.user_id as string | null) ?? ownerByAccount.get(conv.account_id as string)
    if (!owner) continue
    const { error: insErr } = await db.from('ai_pending_replies').insert({
      account_id: conv.account_id, conversation_id: conv.id,
      contact_id: conv.contact_id, config_owner_user_id: owner,
      inbound_message_id: inboundId,
      inbound_text: (last.content_text as string | null) ?? conv.last_message_text,
      attempts: 0, next_retry_at: now.toISOString(), status: 'pending',
      last_error: 'backfill:unanswered',
    })
    if (!insErr) out.enqueued++
    else if (insErr.code !== '23505') console.error('[ai pending] backfill enqueue failed:', insErr)
  }
  return out
}
