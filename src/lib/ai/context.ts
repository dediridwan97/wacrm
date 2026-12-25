import type { SupabaseClient } from '@supabase/supabase-js'
import type { ChatMessage } from './types'
import { aiContextMessageLimit } from './defaults'

interface DbMessage {
  sender_type: 'customer' | 'agent' | 'bot'
  content_text: string | null
  content_type: string
}

/**
 * Fetch the last N text messages of a conversation and map them to the
 * provider-neutral chat shape. Customer messages become `user`; agent
 * and bot messages become `assistant`. Image turns are kept as
 * their caption (or an `[image]` placeholder) so the model knows
 * a photo arrived; the actual pixels are attached separately for
 * the current inbound only (see vision.ts). Other non-text
 * messages (templates, interactive) are excluded.
 *
 * Ordered oldest-first (chronological) so the transcript reads
 * naturally and the most recent customer message lands last.
 */
export async function buildConversationContext(
  db: SupabaseClient,
  conversationId: string,
  limit: number = aiContextMessageLimit(),
): Promise<ChatMessage[]> {
  const { data, error } = await db
    .from('messages')
    .select('sender_type, content_text, content_type')
    .eq('conversation_id', conversationId)
    .in('content_type', ['text', 'image'])
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) throw error

  const rows = ((data ?? []) as DbMessage[]).reverse()
  return rows
    .map((m, i) => {
      const full =
        m.content_text?.trim() ||
        (m.content_type === 'image' && m.sender_type === 'customer' ? '[image]' : '')
      // Older turns capped: long flyer/price dumps bloat prompt latency;
      // latest turn stays full.
      const content = i < rows.length - 1 && full.length > 500 ? `${full.slice(0, 500)}…` : full
      return {
        role: (m.sender_type === 'customer' ? 'user' : 'assistant') as 'user' | 'assistant',
        content,
      }
    })
    .filter((m) => m.content)
}
