import { describe, expect, it } from 'vitest'
import { MAX_PENDING_ATTEMPTS, nextRetryDelayMinutes, shouldEnqueueRetry } from './pending-replies'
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
