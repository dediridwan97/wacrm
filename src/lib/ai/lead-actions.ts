import type { SupabaseClient } from '@supabase/supabase-js'
import { leadTagName, type LeadIntelligence } from './lead-intelligence'
import { notifyAiAlert } from './notify'
import { addContactTagAndDispatch } from '@/lib/contacts/tag-events'

export function shouldCreateDeal(intel: LeadIntelligence, threshold: number): boolean {
  return intel.persona === 'sales' && intel.leadScore >= threshold
}

const LEAD_TAGS = ['ai-lead-hot', 'ai-lead-warm', 'ai-lead-cold']
const TAG_COLORS: Record<string, string> = {
  'ai-lead-hot': '#dc2626', 'ai-lead-warm': '#d97706', 'ai-lead-cold': '#64748b',
}

/**
 * Persist lead intelligence + safe CRM actions. Best-effort by contract:
 * callers wrap in try/catch so a failure here never blocks the WA reply.
 * Idempotent: one current lead tag bucket, one open AI-managed deal per
 * conversation (also enforced by a partial unique index, migration 076).
 * Deal value is always 0 — AI never invents a price.
 */
export async function applyLeadIntelligence(
  db: SupabaseClient,
  args: {
    accountId: string
    conversationId: string
    contactId: string
    ownerUserId: string
    intel: LeadIntelligence
    dealThreshold: number
    handoffReason?: string | null
  },
): Promise<void> {
  const { accountId, conversationId, contactId, ownerUserId, intel } = args
  const { data: prev } = await db.from('conversations')
    .select('ai_lead_score').eq('id', conversationId).eq('account_id', accountId).maybeSingle()
  const prevScore = prev?.ai_lead_score ?? 0
  await db.from('conversations').update({
    ai_persona: intel.persona,
    ai_intent: intel.intent,
    ai_lead_score: intel.leadScore,
    ai_lead_summary: intel.summary || null,
    ai_qualification: intel.qualification,
    ai_next_action: intel.nextAction,
    ai_handoff_reason: args.handoffReason ?? intel.handoffReason,
    ai_last_analyzed_at: new Date().toISOString(),
  }).eq('id', conversationId).eq('account_id', accountId)

  // --- Tag bucket -------------------------------------------------------
  const wanted = leadTagName(intel.leadScore)
  const { data: existingTags } = await db.from('tags')
    .select('id, name').eq('account_id', accountId).in('name', LEAD_TAGS)
  const byName = new Map((existingTags ?? []).map((t: { id: string; name: string }) => [t.name, t.id]))
  let wantedId = byName.get(wanted)
  if (!wantedId) {
    const { data: created } = await db.from('tags')
      .insert({ account_id: accountId, user_id: ownerUserId, name: wanted, color: TAG_COLORS[wanted] })
      .select('id').maybeSingle()
    wantedId = created?.id
    if (!wantedId) {
      const { data: again } = await db.from('tags').select('id')
        .eq('account_id', accountId).eq('name', wanted).maybeSingle()
      wantedId = again?.id
    }
  }
  if (wantedId) {
    await addContactTagAndDispatch({ db, accountId, contactId, tagId: wantedId })
    const staleIds = LEAD_TAGS.filter((n) => n !== wanted)
      .map((n) => byName.get(n)).filter(Boolean) as string[]
    if (staleIds.length) {
      await db.from('contact_tags').delete()
        .eq('contact_id', contactId).in('tag_id', staleIds)
    }
  }

  // --- Lead hot alert: crossing the threshold upward -------------------
  if (prevScore < args.dealThreshold && intel.leadScore >= args.dealThreshold) {
    await notifyAiAlert(db, {
      accountId, conversationId, contactId, type: 'lead_hot',
      title: `Lead panas (skor ${intel.leadScore})`,
      body: (intel.summary || intel.nextAction || 'Prospek menunjukkan minat kuat.').slice(0, 300),
    })
  }

  // --- Deal -------------------------------------------------------------
  if (!shouldCreateDeal(intel, args.dealThreshold)) return
  const notes = [intel.summary, intel.nextAction ? `Next: ${intel.nextAction}` : null]
    .filter(Boolean).join('\n')
  const { data: openDeal } = await db.from('deals').select('id')
    .eq('account_id', accountId).eq('conversation_id', conversationId)
    .eq('ai_managed', true).eq('status', 'open').maybeSingle()
  if (openDeal) {
    await db.from('deals').update({ notes, updated_at: new Date().toISOString() })
      .eq('id', openDeal.id).eq('account_id', accountId)
    return
  }
  const { data: pipeline } = await db.from('pipelines').select('id')
    .eq('account_id', accountId).order('created_at', { ascending: true }).limit(1).maybeSingle()
  if (!pipeline) return
  const { data: stage } = await db.from('pipeline_stages').select('id')
    .eq('pipeline_id', pipeline.id).order('position', { ascending: true }).limit(1).maybeSingle()
  if (!stage) return
  const { data: acct } = await db.from('accounts').select('default_currency')
    .eq('id', accountId).maybeSingle()
  const product = intel.qualification.product_interest
  const { error } = await db.from('deals').insert({
    account_id: accountId, user_id: ownerUserId,
    pipeline_id: pipeline.id, stage_id: stage.id,
    contact_id: contactId, conversation_id: conversationId,
    title: typeof product === 'string' && product ? `AI lead: ${product}` : 'AI lead (WhatsApp)',
    value: 0, currency: acct?.default_currency ?? 'IDR',
    notes, status: 'open', ai_managed: true,
  })
  // 23505 = a concurrent inbound created it first; that is success.
  if (error && error.code !== '23505') throw error
}
