import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import {
  importWebsiteKnowledge,
  WebsiteImportError,
  type WebsiteImportErrorCode,
} from '@/lib/ai/knowledge-website'
import {
  extractPdfKnowledge,
  PdfImportError,
  PDF_IMPORT_MAX_BYTES,
  type PdfImportErrorCode,
} from '@/lib/ai/knowledge-pdf'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

// PDF parsing + a guarded outbound fetch need the Node runtime and a
// little headroom beyond the default function duration.
export const runtime = 'nodejs'
export const maxDuration = 60

const WEBSITE_ERROR_KEYS: Record<WebsiteImportErrorCode, string> = {
  invalid_url: 'ai.knowledge.importInvalidUrl',
  blocked_url: 'ai.knowledge.importBlockedUrl',
  fetch_failed: 'ai.knowledge.importFetchFailed',
  too_large: 'ai.knowledge.importTooLarge',
  unsupported_content: 'ai.knowledge.importUnsupportedContent',
  empty_content: 'ai.knowledge.importEmptyContent',
}

const PDF_ERROR_KEYS: Record<PdfImportErrorCode, string> = {
  pdf_too_large: 'ai.knowledge.importPdfTooLarge',
  pdf_invalid: 'ai.knowledge.importPdfInvalid',
  pdf_encrypted: 'ai.knowledge.importPdfEncrypted',
  pdf_no_text: 'ai.knowledge.importPdfNoText',
}

/**
 * POST /api/ai/knowledge/import  (admin+)
 *
 * Preview-only import: extracts text from a PDF upload (multipart,
 * field `file`) or a public web page (JSON `{ url }`) and returns it
 * for review in the editor. Nothing is saved here — saving goes
 * through POST /api/ai/knowledge like every other document, so the
 * admin can fix the title/category/validity first. A `duplicate`
 * hint is returned when a document from the same source already
 * exists in the account; saving anyway creates a second document.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-kb-import:${userId}`, RATE_LIMITS.knowledgeImport)
    if (!limit.success) return rateLimitResponse(limit)

    const contentType = request.headers.get('content-type') ?? ''

    let preview: {
      title: string
      content: string
      source_type: 'pdf' | 'website'
      source_name: string
      truncated: boolean
      pages?: number
      total_pages?: number
    }

    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData().catch(() => null)
      const file = form?.get('file')
      if (!(file instanceof File)) {
        return NextResponse.json(
          { error: t('ai.knowledge.importFileRequired') },
          { status: 400 },
        )
      }
      if (file.size > PDF_IMPORT_MAX_BYTES) {
        return NextResponse.json(
          { error: t('ai.knowledge.importPdfTooLarge') },
          { status: 413 },
        )
      }
      try {
        const extracted = await extractPdfKnowledge(
          new Uint8Array(await file.arrayBuffer()),
          file.name || 'document.pdf',
        )
        preview = {
          title: extracted.title,
          content: extracted.content,
          source_type: 'pdf',
          source_name: (file.name || 'document.pdf').slice(0, 255),
          truncated: extracted.truncated,
          pages: extracted.pages,
          total_pages: extracted.totalPages,
        }
      } catch (err) {
        if (err instanceof PdfImportError) {
          return NextResponse.json(
            { error: t(PDF_ERROR_KEYS[err.code]) },
            { status: err.code === 'pdf_too_large' ? 413 : 422 },
          )
        }
        throw err
      }
    } else {
      const body = await request.json().catch(() => null)
      try {
        const imported = await importWebsiteKnowledge(body?.url)
        preview = {
          title: imported.title,
          content: imported.content,
          source_type: 'website',
          source_name: imported.sourceUrl.slice(0, 1000),
          truncated: imported.truncated,
        }
      } catch (err) {
        if (err instanceof WebsiteImportError) {
          const status =
            err.code === 'invalid_url' ? 400 : err.code === 'too_large' ? 413 : 422
          return NextResponse.json(
            { error: t(WEBSITE_ERROR_KEYS[err.code]) },
            { status },
          )
        }
        throw err
      }
    }

    const { data: existing } = await supabase
      .from('ai_knowledge_documents')
      .select('id, title')
      .eq('account_id', accountId)
      .eq('source_type', preview.source_type)
      .eq('source_name', preview.source_name)
      .limit(1)
      .maybeSingle()

    return NextResponse.json({
      success: true,
      ...preview,
      duplicate: existing ? { id: existing.id, title: existing.title } : null,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
