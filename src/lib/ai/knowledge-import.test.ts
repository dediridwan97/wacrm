import { describe, expect, it } from 'vitest'
import { isKnowledgeCurrentlyValid, normalizeKnowledgeCategory, parseKnowledgeImport, parseOptionalDate } from './knowledge-import'
import { formatKnowledgeExcerpt } from './knowledge'

describe('parseKnowledgeImport', () => {
  it('imports markdown/csv text with a clean title', () => {
    expect(parseKnowledgeImport('paket-umroh_januari.md', '# Paket\nHarga...')).toEqual({
      title: 'paket umroh januari', content: '# Paket\nHarga...',
    })
    expect(parseKnowledgeImport('harga.csv', 'paket,harga\nA,1').content).toContain('paket,harga')
  })
  it('pretty-prints JSON and rejects invalid/unsupported/empty', () => {
    expect(parseKnowledgeImport('produk.json', '{"a":1}').content).toContain('"a": 1')
    expect(() => parseKnowledgeImport('produk.json', '{nope')).toThrow()
    expect(() => parseKnowledgeImport('produk.pdf', 'x')).toThrow()
    expect(() => parseKnowledgeImport('produk.txt', '  ')).toThrow()
  })
})

describe('knowledge metadata helpers', () => {
  it('normalizes category and dates', () => {
    expect(normalizeKnowledgeCategory('product')).toBe('product')
    expect(normalizeKnowledgeCategory('bogus')).toBe('general')
    expect(parseOptionalDate('')).toBeNull()
    expect(parseOptionalDate('not-a-date')).toBeUndefined()
    expect(parseOptionalDate('2027-01-01')).toContain('2027-01-01')
  })
  it('validity window + active flag', () => {
    const now = new Date('2026-12-23T00:00:00Z')
    expect(isKnowledgeCurrentlyValid({ is_active: true }, now)).toBe(true)
    expect(isKnowledgeCurrentlyValid({ is_active: false }, now)).toBe(false)
    expect(isKnowledgeCurrentlyValid({ valid_until: '2026-12-01T00:00:00Z' }, now)).toBe(false)
    expect(isKnowledgeCurrentlyValid({ valid_from: '2027-01-01T00:00:00Z' }, now)).toBe(false)
  })
  it('excerpt carries source metadata', () => {
    expect(formatKnowledgeExcerpt({ id: '1', content: 'Isi', title: 'Paket Jan', category: 'product', source_name: 'paket.md' }))
      .toContain('[Sumber: Paket Jan | kategori: product | paket.md]')
  })
})
