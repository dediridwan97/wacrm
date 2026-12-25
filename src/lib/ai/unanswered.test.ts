import { describe, expect, it, vi } from 'vitest'
import {
  logUnansweredReport, looksUncertain, normalizeQuestion,
  shouldHotHandoff, summarizeReports,
} from './unanswered'

describe('shouldHotHandoff', () => {
  it('hot >=70 dialihkan', () => {
    expect(shouldHotHandoff({ score: 70 })).toBe(true)
    expect(shouldHotHandoff({ score: 95 })).toBe(true)
  })
  it('di bawah 70 tidak', () => {
    expect(shouldHotHandoff({ score: 69 })).toBe(false)
    expect(shouldHotHandoff({ score: null })).toBe(false)
  })
  it('sekali saja dan tidak merebut dari manusia', () => {
    expect(shouldHotHandoff({ score: 90, alreadyHandedOffAt: '2026-12-25' })).toBe(false)
    expect(shouldHotHandoff({ score: 90, assignedAgentId: 'u1' })).toBe(false)
    expect(shouldHotHandoff({ score: 90, autoreplyDisabled: true })).toBe(false)
  })
})

describe('looksUncertain', () => {
  it('mendeteksi balasan menunda', () => {
    expect(looksUncertain('Saya cek dulu ya kak')).toBe(true)
    expect(looksUncertain('Afwan, belum tahu kak')).toBe(true)
    expect(looksUncertain('')).toBe(true)
  })
  it('jawaban pasti tidak terdeteksi', () => {
    expect(looksUncertain('Harga quad 35,5 juta kak')).toBe(false)
  })
})

describe('logUnansweredReport', () => {
  function fakeDb(existing: unknown[]) {
    const insert = vi.fn(async () => ({ error: null }))
    const chain: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'limit']) chain[m] = vi.fn(() => chain)
    chain.limit = vi.fn(async () => ({ data: existing }))
    return { db: { from: vi.fn(() => ({ ...chain, insert })) }, insert }
  }
  it('mencatat pertanyaan baru', async () => {
    const { db, insert } = fakeDb([])
    await logUnansweredReport(db as never, {
      accountId: 'a', conversationId: 'c', contactId: 'k',
      question: '  bisa   bawa kursi roda? ', reason: 'tidak_paham',
    })
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      question: 'bisa bawa kursi roda?', reason: 'tidak_paham',
    }))
  })
  it('dedupe pertanyaan sama yang masih baru', async () => {
    const { db, insert } = fakeDb([{ id: '1' }])
    await logUnansweredReport(db as never, {
      accountId: 'a', conversationId: 'c', contactId: 'k',
      question: 'x?', reason: 'tanpa_pengetahuan',
    })
    expect(insert).not.toHaveBeenCalled()
  })
})

describe('summarizeReports', () => {
  it('menghitung status, 7 hari, per alasan', () => {
    const now = new Date('2026-12-25T00:00:00Z')
    const s = summarizeReports([
      { status: 'baru', reason: 'tidak_paham', created_at: '2026-12-24T00:00:00Z' },
      { status: 'ditangani', reason: 'tidak_paham', created_at: '2026-12-01T00:00:00Z' },
      { status: 'baru', reason: 'tanpa_pengetahuan', created_at: '2026-12-25T00:00:00Z' },
    ], now)
    expect(s).toEqual({
      baru: 2, ditangani: 1, tujuhHari: 2,
      perAlasan: { tidak_paham: 2, tanpa_pengetahuan: 1 },
    })
  })
  it('normalizeQuestion memangkas', () => {
    expect(normalizeQuestion(' a  b ')).toBe('a b')
  })
})
