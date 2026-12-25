import { describe, it, expect } from 'vitest'
import {
  isExplicitMediaResend,
  shouldSendPackageMedia,
  stripMediaPromise,
} from './media-dedupe'

describe('shouldSendPackageMedia', () => {
  it('sends the first time', () => {
    expect(shouldSendPackageMedia({ code: 'feb28sh', sentCodes: [] })).toBe(true)
    expect(shouldSendPackageMedia({ code: 'feb28sh', sentCodes: null })).toBe(true)
  })

  it('skips a repeat of the same code', () => {
    expect(
      shouldSendPackageMedia({ code: 'feb28sh', sentCodes: ['feb28sh'], inboundText: 'hotelnya di mana kak' }),
    ).toBe(false)
  })

  it('sends a different package code', () => {
    expect(
      shouldSendPackageMedia({ code: 'mar14', sentCodes: ['feb28sh'], inboundText: 'kalau 14 maret gimana' }),
    ).toBe(true)
  })

  it('allows resend on explicit re-request', () => {
    for (const text of ['kirim lagi flyernya kak', 'tolong kirim ulang', 'ulang dong pdfnya', 'resend please']) {
      expect(
        shouldSendPackageMedia({ code: 'feb28sh', sentCodes: ['feb28sh'], inboundText: text }),
      ).toBe(true)
    }
  })

  it('does not treat ordinary follow-ups as re-requests', () => {
    expect(isExplicitMediaResend('makan di makkah termasuk tidak')).toBe(false)
    expect(isExplicitMediaResend(undefined)).toBe(false)
  })
})

describe('stripMediaPromise', () => {
  it('drops the sending promise, keeps the answer', () => {
    expect(
      stripMediaPromise('Di Madinah 3 malam ya kak. Saya kirim flyer dan itinerary-nya ya kak.'),
    ).toBe('Di Madinah 3 malam ya kak.')
  })

  it('never returns empty text', () => {
    expect(stripMediaPromise('Saya kirim flyernya ya kak.')).toBe('Saya kirim flyernya ya kak.')
  })
})
