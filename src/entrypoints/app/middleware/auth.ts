import { deleteCookie, getCookie } from 'hono/cookie'
import { createMiddleware } from 'hono/factory'
import {
  type AccessStore,
  COOKIE_NAME,
  decryptSession,
  LAST_SEEN_THROTTLE_SECONDS,
  type SessionUser,
} from '../../../services/auth'
import { resolveUrl } from '../../../shared/base-path'

declare module 'hono' {
  interface ContextVariableMap {
    /** Signed-in user whose access is approved. Null for anyone else. */
    user: SessionUser | null
    /**
     * Signed-in GitHub user who is NOT approved (pending request or no
     * access entry yet). Only the auth pages that serve the request-access
     * flow should read this; everywhere else such a user is signed out.
     */
    requester?: SessionUser | null
  }
}

function parseAdminUsers(): string[] {
  return (process.env.ADMIN_USERS ?? 'danielnaab')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean)
}

function parseAllowedUsers(): string[] {
  return (process.env.ALLOWED_USERS ?? 'danielnaab')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean)
}

/**
 * Decrypts the session cookie and resolves the user's access once per
 * request, so that `c.get('user')` is only ever an *approved* user.
 *
 * A valid cookie is not authorization: the request-access flow issues a
 * temporary session to unapproved GitHub users, and revoked users may hold
 * old cookies. Those sessions are exposed as `requester` (pending / no
 * entry) or dropped entirely with the cookie cleared (revoked).
 */
export function sessionReader(accessStore: AccessStore) {
  return createMiddleware(async (c, next) => {
    c.set('user', null)
    c.set('requester', null)

    const secret = process.env.SESSION_SECRET
    const cookie = secret ? getCookie(c, COOKIE_NAME) : undefined
    const session =
      secret && cookie ? await decryptSession(cookie, secret) : null
    if (!session) {
      await next()
      return
    }

    const entry = accessStore.get(session.login)
    if (entry?.status === 'approved') {
      c.set('user', session)
      // "Last seen" lets admins tell whether an approved user came back,
      // including on a cookie issued before approval (no new sign-in).
      // Checked against the row already loaded so most requests skip the
      // write; recordSeen re-checks the throttle atomically.
      const now = Math.floor(Date.now() / 1000)
      if (
        entry.lastSeenAt === null ||
        now - entry.lastSeenAt >= LAST_SEEN_THROTTLE_SECONDS
      ) {
        try {
          accessStore.recordSeen(session.login, now)
        } catch (err) {
          // Bookkeeping only: never fail the request over it.
          console.error('[auth] Failed to record last seen:', err)
        }
      }
    } else if (entry?.status === 'revoked') {
      deleteCookie(c, COOKIE_NAME)
    } else if (!entry && parseAllowedUsers().includes(session.login)) {
      // ALLOWED_USERS are approved at sign-in, but each deployment has its
      // own access database, so a cookie minted elsewhere can arrive before
      // the row exists. The env allowlist is authoritative for these logins.
      c.set('user', session)
    } else {
      c.set('requester', session)
    }

    await next()
  })
}

/**
 * Redirects to sign-in unless the request carries an approved user.
 * Approval is resolved by `sessionReader`, which must run first.
 */
export function requireAuth() {
  return createMiddleware(async (c, next) => {
    const user = c.get('user')
    if (!user) {
      const fullPath =
        c.req.path +
        (c.req.url.includes('?') ? `?${c.req.url.split('?')[1]}` : '')
      const returnTo = encodeURIComponent(fullPath)
      return c.redirect(`${resolveUrl('/auth/signin')}?returnTo=${returnTo}`)
    }

    await next()
  })
}

export function requireAdmin() {
  return createMiddleware(async (c, next) => {
    const user = c.get('user')
    if (!user) {
      return c.text('Forbidden', 403)
    }

    if (!parseAdminUsers().includes(user.login)) {
      return c.text('Forbidden', 403)
    }

    await next()
  })
}
