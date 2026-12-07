import { describe, expect, it } from 'bun:test'
import { engagementOf } from '../src/entrypoints/app/routes/admin/engagement'

describe('engagementOf', () => {
  const approved = { status: 'approved' as const, decidedAt: 1000 }

  it('is not returned when there is no activity at all', () => {
    expect(
      engagementOf(approved, {
        lastSeenAt: null,
        lastSignInAt: null,
        lastActivityAt: null,
      }).notYetReturned,
    ).toBe(true)
  })

  it('is not returned when all activity predates approval', () => {
    expect(
      engagementOf(approved, {
        lastSeenAt: null,
        lastSignInAt: 900,
        lastActivityAt: null,
      }).notYetReturned,
    ).toBe(true)
  })

  it('counts a visit after approval as returned', () => {
    expect(
      engagementOf(approved, {
        lastSeenAt: 1001,
        lastSignInAt: 900,
        lastActivityAt: null,
      }).notYetReturned,
    ).toBe(false)
  })

  it('counts a sign-in after approval as returned', () => {
    expect(
      engagementOf(approved, {
        lastSeenAt: null,
        lastSignInAt: 1500,
        lastActivityAt: null,
      }).notYetReturned,
    ).toBe(false)
  })

  it('reports the latest of last seen and last sign-in as last active', () => {
    expect(
      engagementOf(approved, {
        lastSeenAt: 1200,
        lastSignInAt: 1500,
        lastActivityAt: null,
      }).lastActiveAt,
    ).toBe(1500)
  })

  it('never flags a user who is not approved', () => {
    expect(
      engagementOf(
        { status: 'pending', decidedAt: null },
        {
          lastSeenAt: null,
          lastSignInAt: null,
          lastActivityAt: null,
        },
      ).notYetReturned,
    ).toBe(false)
  })

  it('does not flag an approved user with no approval time', () => {
    expect(
      engagementOf(
        { status: 'approved', decidedAt: null },
        {
          lastSeenAt: null,
          lastSignInAt: null,
          lastActivityAt: null,
        },
      ).notYetReturned,
    ).toBe(false)
  })

  it('counts recorded activity after approval as returned', () => {
    // Returned on an older cookie before last-seen tracking existed.
    expect(
      engagementOf(approved, {
        lastSeenAt: null,
        lastSignInAt: 900,
        lastActivityAt: 1100,
      }).notYetReturned,
    ).toBe(false)
  })
})
