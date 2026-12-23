export const KNOWLEDGE_CATEGORIES = ['product', 'faq', 'policy', 'general'] as const
export type KnowledgeCategory = (typeof KNOWLEDGE_CATEGORIES)[number]

export function normalizeKnowledgeCategory(v: unknown): KnowledgeCategory {
  return KNOWLEDGE_CATEGORIES.includes(v as KnowledgeCategory)
    ? (v as KnowledgeCategory)
    : 'general'
}

/** Parse an optional ISO date/datetime; returns null for empty, undefined for invalid. */
export function parseOptionalDate(v: unknown): string | null | undefined {
  if (v === null || v === undefined || v === '') return null
  if (typeof v !== 'string') return undefined
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
}

export interface ImportedKnowledge { title: string; content: string }

/**
 * Convert a browser-read text file (.txt/.md/.csv/.json) into KB content.
 * Pure/client-safe so it is unit-testable. JSON is pretty-printed; CSV rows
 * are kept verbatim (chunking/retrieval handle them) with a header hint.
 */
export function parseKnowledgeImport(fileName: string, raw: string): ImportedKnowledge {
  const title = fileName.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim() || fileName
  const text = raw.replace(/^\uFEFF/, '').trim()
  if (!text) throw new Error('empty')
  const ext = fileName.toLowerCase().split('.').pop()
  if (ext === 'json') {
    try {
      return { title, content: JSON.stringify(JSON.parse(text), null, 2) }
    } catch {
      throw new Error('invalid_json')
    }
  }
  if (!['txt', 'md', 'csv'].includes(ext ?? '')) throw new Error('unsupported')
  return { title, content: text }
}

export function isKnowledgeCurrentlyValid(
  doc: { is_active?: boolean | null; valid_from?: string | null; valid_until?: string | null },
  now = new Date(),
): boolean {
  if (doc.is_active === false) return false
  if (doc.valid_from && new Date(doc.valid_from) > now) return false
  if (doc.valid_until && new Date(doc.valid_until) <= now) return false
  return true
}
