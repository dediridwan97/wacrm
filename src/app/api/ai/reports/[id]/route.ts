import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { loadEmbeddingsKey } from '@/lib/ai/config'
import { ingestDocument } from '@/lib/ai/knowledge'

/**
 * POST /api/ai/reports/:id (admin+)
 *  { action: 'handled' }            -> tandai ditangani
 *  { action: 'learn', answer }      -> simpan jawaban sebagai pengetahuan
 *     FAQ (diindeks, langsung dipakai AI berikutnya) + tandai ditangani
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const { id } = await params
    const body = await request.json().catch(() => null)
    const action = body?.action
    const db = supabaseAdmin()

    const { data: report, error: loadErr } = await db
      .from('ai_unanswered_reports')
      .select('id, question, status, knowledge_document_id')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (loadErr) throw loadErr
    if (!report) {
      return NextResponse.json({ error: 'Laporan tidak ditemukan' }, { status: 404 })
    }

    if (action === 'handled') {
      const { error } = await db.from('ai_unanswered_reports').update({
        status: 'ditangani', handled_by: userId,
        handled_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq('id', id).eq('account_id', accountId)
      if (error) throw error
      return NextResponse.json({ success: true })
    }

    if (action === 'learn') {
      const answer = typeof body?.answer === 'string' ? body.answer.trim() : ''
      if (!answer) {
        return NextResponse.json({ error: 'Jawaban wajib diisi' }, { status: 400 })
      }
      if (report.knowledge_document_id) {
        return NextResponse.json({
          success: true, alreadyLearned: true,
          knowledge_document_id: report.knowledge_document_id,
        })
      }
      const title = `FAQ: ${report.question.slice(0, 120)}`
      const content = `Pertanyaan: ${report.question}\n\nJawaban: ${answer}`
      const { data: doc, error: docErr } = await db
        .from('ai_knowledge_documents')
        .insert({
          account_id: accountId, created_by: userId, title, content,
          category: 'faq', is_active: true,
          source_type: 'manual', source_name: 'Laporan AI',
        })
        .select('id').single()
      if (docErr || !doc) throw docErr ?? new Error('Gagal menyimpan pengetahuan')

      let warning: string | null = null
      try {
        const { key: embeddingsApiKey } = await loadEmbeddingsKey(accountId)
        await ingestDocument(db, accountId, { embeddingsApiKey }, doc.id, content)
      } catch (err) {
        warning = 'Pengetahuan tersimpan tetapi belum terindeks; coba reindex di Agen AI.'
        console.error('[ai laporan] ingest failed:', err)
      }

      const { error } = await db.from('ai_unanswered_reports').update({
        status: 'ditangani', answer, knowledge_document_id: doc.id,
        handled_by: userId, handled_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }).eq('id', id).eq('account_id', accountId)
      if (error) throw error
      return NextResponse.json({ success: true, knowledge_document_id: doc.id, warning })
    }

    return NextResponse.json({ error: 'Aksi tidak dikenal' }, { status: 400 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
