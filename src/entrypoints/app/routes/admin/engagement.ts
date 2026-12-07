import type { AccessEntry } from '../../../../services/auth'

export interface EngagementSignals {
  /** Most recent authenticated request, throttled (access store). */
  lastSeenAt: number | null
  /** Most recent GitHub OAuth sign-in (user profile upsert). */
  lastSignInAt: number | null
}

export interface Engagement {
  lastActiveAt: number | null
  /** Approved, but no sign-in or visit at or after the approval time. */
  notYetReturned: boolean
}

/**
 * Whether an approved user has come back since approval.
 *
 * Last sign-in counts as well as last seen, so users who returned before
 * last-seen tracking existed aren't flagged.
 */
export function engagementOf(
  entry: Pick<AccessEntry, 'status' | 'decidedAt'>,
  signals: EngagementSignals,
): Engagement {
  const times = [signals.lastSeenAt, signals.lastSignInAt].filter(
    (t): t is number => t !== null,
  )
  const lastActiveAt = times.length > 0 ? Math.max(...times) : null
  const notYetReturned =
    entry.status === 'approved' &&
    entry.decidedAt !== null &&
    (lastActiveAt === null || lastActiveAt < entry.decidedAt)
  return { lastActiveAt, notYetReturned }
}
