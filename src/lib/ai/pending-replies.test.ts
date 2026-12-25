import { describe, expect, it } from 'vitest'
import { MAX_PENDING_ATTEMPTS, isBackfillCandidate, nextRetryDelayMinutes, shouldEnqueueRetry } from './pending-replies'
import { AiError } from './types'

describe('pending replies backoff', () => {
  it('1/5/15/60 lalu berhenti di maks percobaan', () => {
    expect([0,1,2,3,4].map(nextRetryDelayMinutes)).toEqual([1,5,15,60,60])
    expect(nextRetryDelayMinutes(MAX_PENDING_ATTEMPTS)).toBeNull()
  })
  it('hanya error provider retryable yang diantrekan', () => {
    expect(shouldEnqueueRetry(new AiError('x',{code:'provider_error',status:502,providerStatus:503}))).toBe(true)
    expect(shouldEnqueueRetry(new AiError('x',{code:'rate_limited',status:429}))).toBe(true)
    expect(shouldEnqueueRetry(new AiError('x',{code:'invalid_key',status:401,providerStatus:401}))).toBe(false)
    expect(shouldEnqueueRetry(new Error('boom'))).toBe(false)
  })
})

describe('backfill candidate', () => {
  const now = new Date('2026-12-25T07:00:00Z')
  const base = { lastSenderType: 'customer', assignedAgentId: null, autoreplyDisabled: false, handoffTakenAt: null, status: 'open', now }
  it('inbound 10 menit lalu dalam 24 jam = kandidat', () => {
    expect(isBackfillCandidate({ ...base, lastMessageAt: '2026-12-25T06:50:00Z' })).toBe(true)
  })
  it('terlalu baru, terlalu lama, sudah dibalas, ditugaskan, handoff = bukan', () => {
    expect(isBackfillCandidate({ ...base, lastMessageAt: '2026-12-25T06:59:00Z' })).toBe(false)
    expect(isBackfillCandidate({ ...base, lastMessageAt: '2026-12-24T06:00:00Z' })).toBe(false)
    expect(isBackfillCandidate({ ...base, lastMessageAt: '2026-12-25T06:50:00Z', lastSenderType: 'bot' })).toBe(false)
    expect(isBackfillCandidate({ ...base, lastMessageAt: '2026-12-25T06:50:00Z', assignedAgentId: 'a' })).toBe(false)
    expect(isBackfillCandidate({ ...base, lastMessageAt: '2026-12-25T06:50:00Z', autoreplyDisabled: true })).toBe(false)
    expect(isBackfillCandidate({ ...base, lastMessageAt: '2026-12-25T06:50:00Z', handoffTakenAt: '2026-12-25T06:55:00Z' })).toBe(false)
  })
})
