import type { AccessEntry } from '../../../../services/auth'

export interface EngagementSignals {
  /** Most recent authenticated request, throttled (access store). */
  lastSeenAt: number | null
  /** Most recent GitHub OAuth sign-in (user profile upsert). */
  lastSignInAt: number | null
  /** Most recent recorded activity event (sign-in, project, AI call). */
  lastActivityAt: number | null
}

export interface Engagement {
  /** Latest of all signals, or null if there are none. */
  lastActiveAt: number | null
  /** Approved, but no signal at or after the approval time. */
  notYetReturned: boolean
}

/**
 * Whether an approved user has come back since approval.
 *
 * Any signal counts, not only last seen: last-seen tracking starts empty
 * for existing users, and someone who returned on an older session cookie
 * may only show up as projects or AI calls in the activity log.
 */
export function engagementOf(
  entry: Pick<AccessEntry, 'status' | 'decidedAt'>,
  signals: EngagementSignals,
): Engagement {
  const times = [
    signals.lastSeenAt,
    signals.lastSignInAt,
    signals.lastActivityAt,
  ].filter((t): t is number => t !== null)
  const lastActiveAt = times.length > 0 ? Math.max(...times) : null
  const notYetReturned =
    entry.status === 'approved' &&
    entry.decidedAt !== null &&
    (lastActiveAt === null || lastActiveAt < entry.decidedAt)
  return { lastActiveAt, notYetReturned }
}
