import { NextResponse } from 'next/server'
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadEmbeddingsKey } from '@/lib/ai/config'
import { ingestDocument, type IngestResult } from '@/lib/ai/knowledge'
import { AiError } from '@/lib/ai/types'
import { normalizeKnowledgeCategory, parseOptionalDate } from '@/lib/ai/knowledge-import'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

type Params = { params: Promise<{ id: string }> }

/**
 * GET /api/ai/knowledge/[id] — full document (any member).
 */
export async function GET(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { id } = await params
    const { data, error } = await supabase
      .from('ai_knowledge_documents')
      .select('id, title, content, updated_at, category, is_active, valid_from, valid_until, source_type, source_name')
      .eq('account_id', accountId)
      .eq('id', id)
      .maybeSingle()
    if (error) {
      console.error('[ai/knowledge/[id] GET] error:', error)
      return NextResponse.json({ error: t('ai.knowledge.loadDocFailed') }, { status: 500 })
    }
    if (!data) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    return NextResponse.json(data)
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * PATCH /api/ai/knowledge/[id]  (admin+) — update title/content and
 * re-index when the content changed.
 */
export async function PATCH(request: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-kb:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const { id } = await params
    const body = await request.json().catch(() => null)
    const title = typeof body?.title === 'string' ? body.title.trim() : undefined
    const content = typeof body?.content === 'string' ? body.content.trim() : undefined
    const hasMeta = ['category','is_active','valid_from','valid_until','source_name','source_type'].some((k) => k in (body ?? {}))
    if (title === undefined && content === undefined && !hasMeta) {
      return NextResponse.json({ error: t('ai.knowledge.nothingToUpdate') }, { status: 400 })
    }
    if (title !== undefined && !title) {
      return NextResponse.json({ error: t('common.titleEmpty') }, { status: 400 })
    }
    if (content !== undefined && !content) {
      return NextResponse.json({ error: t('ai.knowledge.contentEmpty') }, { status: 400 })
    }

    const update: Record<string, unknown> = {}
    if (title !== undefined) update.title = title
    if (content !== undefined) update.content = content
    if ('category' in (body ?? {})) update.category = normalizeKnowledgeCategory(body.category)
    if ('is_active' in (body ?? {})) update.is_active = body.is_active === true
    if ('source_name' in (body ?? {})) update.source_name = typeof body.source_name === 'string' ? body.source_name.slice(0,1000) : null
    if ('source_type' in (body ?? {})) update.source_type = ['file','pdf','website'].includes(body.source_type) ? body.source_type : 'manual'
    for (const k of ['valid_from','valid_until'] as const) {
      if (k in (body ?? {})) {
        const parsed = parseOptionalDate(body[k])
        if (parsed === undefined) return NextResponse.json({ error: t('ai.knowledge.nothingToUpdate') }, { status: 400 })
        update[k] = parsed
      }
    }

    const { data: updated, error } = await supabase
      .from('ai_knowledge_documents')
      .update(update)
      .eq('account_id', accountId)
      .eq('id', id)
      .select('id')
      .maybeSingle()
    if (error) {
      console.error('[ai/knowledge/[id] PATCH] error:', error)
      return NextResponse.json({ error: t('ai.knowledge.updateDocFailed') }, { status: 500 })
    }
    if (!updated) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })

    if (content !== undefined) {
      const { key: embeddingsApiKey, corrupt } = await loadEmbeddingsKey(accountId)
      let ingest: IngestResult
      try {
        ingest = await ingestDocument(supabase, accountId, { embeddingsApiKey }, id, content)
      } catch (err) {
        const message = err instanceof AiError ? err.message : t('ai.knowledge.indexingFailed')
        console.error('[ai/knowledge/[id] PATCH] ingest error:', err)
        return NextResponse.json(
          {
            success: true,
            warning: t('ai.knowledge.updatedNotIndexed', { message }),
          },
          { status: 200 },
        )
      }
      if (ingest.keywordOnly) {
        const message =
          ingest.embedError instanceof AiError
            ? ingest.embedError.message
            : t('ai.knowledge.indexingFailed')
        console.error('[ai/knowledge/[id] PATCH] embedding error:', ingest.embedError)
        return NextResponse.json({
          success: true,
          keyword_only: true,
          warning: t('ai.knowledge.updatedIndexFailed', { message }),
        })
      }
      if (corrupt) {
        return NextResponse.json({
          success: true,
          warning:
            t('ai.knowledge.updatedKeywordOnly'),
        })
      }
    }

    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * DELETE /api/ai/knowledge/[id]  (admin+) — chunks cascade.
 */
export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { id } = await params
    const { error } = await supabase
      .from('ai_knowledge_documents')
      .delete()
      .eq('account_id', accountId)
      .eq('id', id)
    if (error) {
      console.error('[ai/knowledge/[id] DELETE] error:', error)
      return NextResponse.json({ error: t('ai.knowledge.deleteDocFailed') }, { status: 500 })
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
