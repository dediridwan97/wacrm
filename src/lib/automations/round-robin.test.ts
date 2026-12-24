import { describe, expect, it } from 'vitest'
import { pickRoundRobinAgent } from './round-robin'

const NOW = Date.parse('2026-12-24T15:00:00Z')
const fresh = new Date(NOW - 5_000).toISOString()
const stale = new Date(NOW - 10 * 60_000).toISOString()

describe('pickRoundRobinAgent', () => {
  it('picks the least-loaded online/away member', () => {
    expect(pickRoundRobinAgent([
      { user_id: 'a', presence: { status: 'online', last_seen_at: fresh }, openCount: 5 },
      { user_id: 'b', presence: { status: 'away', last_seen_at: fresh }, openCount: 1 },
      { user_id: 'c', presence: { status: 'online', last_seen_at: stale }, openCount: 0 },
    ], NOW)).toBe('b')
  })
  it('falls back to all members when nobody is present', () => {
    expect(pickRoundRobinAgent([
      { user_id: 'a', presence: null, openCount: 3 },
      { user_id: 'b', presence: { status: 'online', last_seen_at: stale }, openCount: 1 },
    ], NOW)).toBe('b')
  })
  it('breaks ties online before away, then user_id', () => {
    expect(pickRoundRobinAgent([
      { user_id: 'a', presence: { status: 'away', last_seen_at: fresh }, openCount: 2 },
      { user_id: 'z', presence: { status: 'online', last_seen_at: fresh }, openCount: 2 },
    ], NOW)).toBe('z')
  })
  it('returns undefined with no members', () => {
    expect(pickRoundRobinAgent([], NOW)).toBeUndefined()
  })
})
