import type { SupabaseClient } from '@supabase/supabase-js'

/** Skor lead dianggap hot prospek: langsung dialihkan ke manusia. */
export const HOT_LEAD_SCORE = 70

export type UnansweredReason = 'tidak_paham' | 'tanpa_pengetahuan' | 'tanpa_jawaban'

export const HOT_HANDOFF_MESSAGE =
  'Baik kak, terima kasih. Agar dibantu lebih cepat dan pasti, saya teruskan langsung ke tim kami ya kak. Mohon ditunggu sebentar.'

export const UNKNOWN_HANDOFF_MESSAGE =
  'Afwan kak, pertanyaan itu belum bisa saya pastikan jawabannya. Saya teruskan langsung ke tim kami agar dijawab dengan benar ya kak. Mohon ditunggu sebentar.'

/** Hot dan belum pernah dialihkan karena hot, belum dipegang manusia. */
export function shouldHotHandoff(args: {
  score: number | null | undefined
  alreadyHandedOffAt?: string | null
  assignedAgentId?: string | null
  autoreplyDisabled?: boolean | null
}): boolean {
  return (
    (args.score ?? 0) >= HOT_LEAD_SCORE &&
    !args.alreadyHandedOffAt &&
    !args.assignedAgentId &&
    !args.autoreplyDisabled
  )
}

const UNCERTAIN_PHRASES = [
  'saya cek dulu ya', 'perlu dicek dulu', 'perlu di cek dulu',
  'belum tahu', 'tidak tahu', 'belum bisa saya pastikan',
  'belum dapat saya pastikan', 'harus dicek dulu',
  'akan saya tanyakan', 'saya tanyakan dulu', 'belum ada informasinya',
  'tidak ada informasinya', 'di luar pengetahuan',
]

/** Balasan model yang isinya hanya menunda/mengecek = tidak paham. */
export function looksUncertain(text: string | null | undefined): boolean {
  if (!text) return true
  const t = text.toLowerCase()
  return UNCERTAIN_PHRASES.some((p) => t.includes(p))
}

export function normalizeQuestion(q: string): string {
  return q.trim().replace(/\s+/g, ' ').slice(0, 1000)
}

/**
 * Catat pertanyaan yang tidak dipahami AI untuk menu Laporan AI.
 * Dedupe: pertanyaan sama yang masih berstatus baru di percakapan
 * yang sama tidak dicatat dua kali. Best-effort, tidak pernah throw.
 */
export async function logUnansweredReport(
  db: SupabaseClient,
  args: {
    accountId: string
    conversationId: string
    contactId: string
    question: string
    reason: UnansweredReason
  },
): Promise<void> {
  const question = normalizeQuestion(args.question || '')
  if (!question) return
  try {
    const { data: existing } = await db
      .from('ai_unanswered_reports')
      .select('id')
      .eq('account_id', args.accountId)
      .eq('conversation_id', args.conversationId)
      .eq('question', question)
      .eq('status', 'baru')
      .limit(1)
    if (existing && existing.length > 0) return
    const { error } = await db.from('ai_unanswered_reports').insert({
      account_id: args.accountId,
      conversation_id: args.conversationId,
      contact_id: args.contactId,
      question,
      reason: args.reason,
    })
    if (error) console.error('[ai laporan] log failed:', error)
  } catch (err) {
    console.error('[ai laporan] log failed:', err)
  }
}

/** Ringkasan hitungan untuk halaman Laporan AI. */
export function summarizeReports(
  rows: { status: string; reason: string; created_at: string }[],
  now = new Date(),
): { baru: number; ditangani: number; tujuhHari: number; perAlasan: Record<string, number> } {
  const weekAgo = now.getTime() - 7 * 24 * 60 * 60 * 1000
  const perAlasan: Record<string, number> = {}
  let baru = 0
  let ditangani = 0
  let tujuhHari = 0
  for (const r of rows) {
    if (r.status === 'baru') baru++
    else if (r.status === 'ditangani') ditangani++
    if (new Date(r.created_at).getTime() >= weekAgo) tujuhHari++
    perAlasan[r.reason] = (perAlasan[r.reason] ?? 0) + 1
  }
  return { baru, ditangani, tujuhHari, perAlasan }
}
