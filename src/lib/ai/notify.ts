import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Owner alerts for AI events (handoff, hot lead). Inserts in-app
 * notifications (realtime + browser listener surface them). Recipients:
 * the configured handoff agent when given, otherwise every owner/admin
 * of the account. Deduped: no second unread alert of the same type for
 * the same conversation+recipient. Best-effort — never throws.
 */
export async function notifyAiAlert(
  db: SupabaseClient,
  args: {
    accountId: string
    conversationId: string
    contactId: string
    type: 'ai_handoff' | 'lead_hot'
    title: string
    body: string
    recipientUserId?: string | null
  },
): Promise<void> {
  try {
    let recipients: string[] = args.recipientUserId ? [args.recipientUserId] : []
    if (recipients.length === 0) {
      const { data } = await db
        .from('profiles')
        .select('user_id')
        .eq('account_id', args.accountId)
        .in('account_role', ['owner', 'admin'])
      recipients = (data ?? []).map((p: { user_id: string }) => p.user_id)
    }
    for (const userId of recipients) {
      const { data: existing } = await db
        .from('notifications')
        .select('id')
        .eq('account_id', args.accountId)
        .eq('user_id', userId)
        .eq('type', args.type)
        .eq('conversation_id', args.conversationId)
        .is('read_at', null)
        .limit(1)
      if (existing && existing.length > 0) continue
      await db.from('notifications').insert({
        account_id: args.accountId,
        user_id: userId,
        type: args.type,
        conversation_id: args.conversationId,
        contact_id: args.contactId,
        actor_user_id: null,
        title: args.title,
        body: args.body,
      })
    }
  } catch (err) {
    console.error('[ai notify] alert failed (continuing):', err)
  }
}
