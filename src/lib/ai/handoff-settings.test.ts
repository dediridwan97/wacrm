import { describe, expect, it } from 'vitest'
import {
  handoffPauseExpired,
  handoffPausedUntil,
  matchHandoffKeyword,
  normalizeNotifyNumber,
  parseHandoffKeywords,
  renderHandoffMessage,
} from './handoff-settings'

describe('handoff keywords', () => {
  it('parses lines/commas and drops short phrases', () => {
    expect(parseHandoffKeywords('refund\nkomplain berat, ok')).toEqual(['refund', 'komplain berat'])
  })
  it('matches contains case-insensitively', () => {
    expect(matchHandoffKeyword('minta refund', 'Kak saya MINTA REFUND sekarang')).toBe('minta refund')
    expect(matchHandoffKeyword('refund', 'harga berapa')).toBeNull()
  })
})

describe('renderHandoffMessage', () => {
  it('fills placeholders', () => {
    expect(renderHandoffMessage('Halo {nama}, diteruskan ke {cs} ({nomor})', { nama: 'Budi', cs: 'Dedi', nomor: '6281' }))
      .toBe('Halo Budi, diteruskan ke Dedi (6281)')
  })
  it('falls back to default', () => {
    expect(renderHandoffMessage('', {})).toContain('tim CS')
  })
})

describe('pause', () => {
  const now = new Date('2026-12-25T00:00:00Z')
  it('manual has no expiry, durations add hours', () => {
    expect(handoffPausedUntil('manual', now)).toBeNull()
    expect(handoffPausedUntil('6h', now)?.toISOString()).toBe('2026-12-25T06:00:00.000Z')
  })
  it('expired only while unclaimed', () => {
    const base = { pausedUntil: '2026-12-24T00:00:00Z', now }
    expect(handoffPauseExpired({ ...base, assignedAgentId: null, takenAt: null })).toBe(true)
    expect(handoffPauseExpired({ ...base, assignedAgentId: 'a', takenAt: null })).toBe(false)
    expect(handoffPauseExpired({ ...base, assignedAgentId: null, takenAt: 'x' })).toBe(false)
  })
})

describe('normalizeNotifyNumber', () => {
  it('digits only, min length', () => {
    expect(normalizeNotifyNumber('+62 812-3456-7890')).toBe('6281234567890')
    expect(normalizeNotifyNumber('123')).toBeNull()
  })
})
