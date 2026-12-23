// ============================================================
// PDF -> knowledge-base text extraction (server-side).
//
// Uses `unpdf` (MIT, PDF.js serverless build): pure JS/WASM, no native
// binary, runs on Vercel. Only the extracted text + file name are kept;
// the original PDF bytes are never stored. Scanned/image-only PDFs have
// no text layer — that is reported honestly (OCR is not supported)
// instead of saving an empty document.
// ============================================================

export const PDF_IMPORT_MAX_BYTES = 10_000_000
export const PDF_IMPORT_MAX_PAGES = 100
export const PDF_IMPORT_MAX_CHARS = 200_000
const MIN_TEXT_CHARS = 20

export type PdfImportErrorCode =
  | 'pdf_too_large'
  | 'pdf_invalid'
  | 'pdf_encrypted'
  | 'pdf_no_text'

export class PdfImportError extends Error {
  constructor(readonly code: PdfImportErrorCode) {
    super(code)
    this.name = 'PdfImportError'
  }
}

export interface ExtractedPdf {
  title: string
  content: string
  pages: number
  totalPages: number
  truncated: boolean
}

interface PdfParserResult {
  text: string
  totalPages: number
  metadataTitle: string | null
}

/** Injectable for tests; defaults to unpdf. */
export type PdfParser = (bytes: Uint8Array, maxPages: number) => Promise<PdfParserResult>

async function parseWithUnpdf(bytes: Uint8Array, maxPages: number): Promise<PdfParserResult> {
  const { getDocumentProxy, extractText } = await import('unpdf')
  const pdf = await getDocumentProxy(bytes)
  try {
    const totalPages = pdf.numPages
    const pages = Array.from(
      { length: Math.min(totalPages, maxPages) },
      (_, i) => i + 1,
    )
    const { text } = await extractText(pdf, { pages, mergePages: true })
    let metadataTitle: string | null = null
    try {
      const meta = await pdf.getMetadata()
      const info = meta?.info as { Title?: unknown } | undefined
      if (typeof info?.Title === 'string' && info.Title.trim()) {
        metadataTitle = info.Title.trim()
      }
    } catch {
      // Metadata is a nicety; extraction already succeeded.
    }
    return { text, totalPages, metadataTitle }
  } finally {
    // unpdf's proxy may not expose destroy(); cleanup is best-effort and
    // must never mask a successful extraction.
    try {
      await (pdf as { destroy?: () => Promise<void> }).destroy?.()
    } catch {
      /* ignore */
    }
  }
}

function isEncryptedError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return (
    err.name === 'PasswordException' ||
    /password/i.test(err.message) ||
    /encrypted/i.test(err.message)
  )
}

export async function extractPdfKnowledge(
  bytes: Uint8Array,
  fileName: string,
  parse: PdfParser = parseWithUnpdf,
): Promise<ExtractedPdf> {
  if (bytes.byteLength === 0) throw new PdfImportError('pdf_invalid')
  if (bytes.byteLength > PDF_IMPORT_MAX_BYTES) throw new PdfImportError('pdf_too_large')
  // Cheap magic check before handing bytes to the parser.
  const header = new TextDecoder('latin1').decode(bytes.slice(0, 1024))
  if (!header.includes('%PDF-')) throw new PdfImportError('pdf_invalid')

  let result: PdfParserResult
  try {
    result = await parse(bytes, PDF_IMPORT_MAX_PAGES)
  } catch (err) {
    if (err instanceof PdfImportError) throw err
    throw new PdfImportError(isEncryptedError(err) ? 'pdf_encrypted' : 'pdf_invalid')
  }

  const cleaned = result.text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (cleaned.length < MIN_TEXT_CHARS) throw new PdfImportError('pdf_no_text')

  const truncated =
    result.totalPages > PDF_IMPORT_MAX_PAGES || cleaned.length > PDF_IMPORT_MAX_CHARS
  const content =
    cleaned.length > PDF_IMPORT_MAX_CHARS
      ? cleaned.slice(0, PDF_IMPORT_MAX_CHARS).trimEnd()
      : cleaned

  const fallbackTitle =
    fileName.replace(/\.pdf$/i, '').replace(/[-_]+/g, ' ').trim() || fileName
  return {
    title: (result.metadataTitle ?? fallbackTitle).slice(0, 200),
    content,
    pages: Math.min(result.totalPages, PDF_IMPORT_MAX_PAGES),
    totalPages: result.totalPages,
    truncated,
  }
}
