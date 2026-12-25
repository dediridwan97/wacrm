import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { summarizeReports } from '@/lib/ai/unanswered'

/** GET — daftar laporan pertanyaan tak dipahami AI + ringkasan (member). */
export async function GET(request: Request) {
  try {
    const { accountId } = await getCurrentAccount()
    const status = new URL(request.url).searchParams.get('status')
    let query = supabaseAdmin()
      .from('ai_unanswered_reports')
      .select(
        'id, conversation_id, contact_id, question, reason, status, answer, knowledge_document_id, handled_at, created_at, contact:contacts(name, phone)',
      )
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(200)
    if (status === 'baru' || status === 'ditangani') query = query.eq('status', status)
    const { data, error } = await query
    if (error) throw error

    const { data: all } = await supabaseAdmin()
      .from('ai_unanswered_reports')
      .select('status, reason, created_at')
      .eq('account_id', accountId)
      .limit(1000)
    return NextResponse.json({
      reports: data ?? [],
      summary: summarizeReports(all ?? []),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
