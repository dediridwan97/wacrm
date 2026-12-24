import { derivePresence, type StoredPresence } from '@/lib/presence'

export interface RoundRobinCandidate {
  user_id: string
  presence?: { status: StoredPresence; last_seen_at: string } | null
  openCount: number
}

/**
 * Least-loaded assignment ("round robin" in the builder UI):
 * prefer members who are currently online or away, pick whoever has
 * the fewest open assigned conversations; ties break online-before-away
 * then user_id for determinism. When nobody is present, fall back to
 * all members so the conversation still gets an owner.
 */
export function pickRoundRobinAgent(
  candidates: RoundRobinCandidate[],
  now: number = Date.now(),
): string | undefined {
  if (candidates.length === 0) return undefined
  const scored = candidates.map((c) => ({
    ...c,
    status: derivePresence(c.presence?.status, c.presence?.last_seen_at, now),
  }))
  const present = scored.filter((c) => c.status !== 'offline')
  const pool = present.length > 0 ? present : scored
  pool.sort((a, b) => {
    if (a.openCount !== b.openCount) return a.openCount - b.openCount
    const rank = (s: string) => (s === 'online' ? 0 : s === 'away' ? 1 : 2)
    if (rank(a.status) !== rank(b.status)) return rank(a.status) - rank(b.status)
    return a.user_id.localeCompare(b.user_id)
  })
  return pool[0].user_id
}
