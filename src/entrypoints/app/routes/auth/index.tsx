import { type Context, Hono } from 'hono'
import { deleteCookie, setCookie } from 'hono/cookie'
import { Layout } from '../../../../design-system/components/flex-layout'
import type { ActivityStore } from '../../../../services/activity'
import type {
  AccessStatus,
  AccessStore,
  GitHubUser,
  UserStore,
} from '../../../../services/auth'
import {
  COOKIE_MAX_AGE,
  COOKIE_NAME,
  contactEmail,
  encryptSession,
  exchangeCodeForToken,
  fetchUserEmails,
  fetchUserProfile,
  hasAllowedEmailDomain,
} from '../../../../services/auth'
import { getDeploymentName, resolveUrl } from '../../../../shared/base-path'
import { getExternalOrigin } from '../../../../shared/external-origin'
import { formatDate } from '../admin/view-model'
import {
  AccessDeniedPage,
  AccessPendingPage,
  type PendingRequestView,
  RequestAccessPage,
} from './components'

const NOTE_MAX_LENGTH = 1000

/** Trim the optional request note, cap its length; empty → null. */
function parseNote(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().slice(0, NOTE_MAX_LENGTH)
  return trimmed === '' ? null : trimmed
}

/** Where a user who already has an access entry belongs. */
function redirectForStatus(c: Context, status: AccessStatus) {
  switch (status) {
    case 'pending':
      return c.redirect(resolveUrl('/auth/access-pending'))
    case 'approved':
      return c.redirect(resolveUrl('/'))
    case 'revoked':
      return c.redirect(resolveUrl('/auth/access-denied'))
  }
}

/**
 * Temporary session for someone who is not approved yet, so the
 * request-access and access-pending pages know who they are.
 */
async function startRequesterSession(
  c: Context,
  ghUser: GitHubUser,
  sessionSecret: string,
): Promise<void> {
  const encryptedSession = await encryptSession(
    {
      login: ghUser.login,
      name: ghUser.name ?? ghUser.login,
      avatarUrl: ghUser.avatar_url,
    },
    sessionSecret,
  )
  setCookie(c, COOKIE_NAME, encryptedSession, {
    httpOnly: true,
    sameSite: 'Lax',
    maxAge: COOKIE_MAX_AGE,
    path: '/',
  })
}

export function createAuthRoutes(
  userStore: UserStore,
  accessStore: AccessStore,
  options?: { activityStore?: ActivityStore },
): Hono {
  const auth = new Hono()

  /**
   * Slack details for an access request: who, how to reach them, why.
   * An update always mentions the note, so a removed note is visible.
   */
  function requestDetails(
    user: { login: string; name: string },
    deployment: string,
    note: string | null,
    kind: 'requested' | 'updated',
  ): string {
    const profile = userStore.get(user.login)
    const email = profile ? contactEmail(profile) : null
    const action =
      kind === 'requested'
        ? 'requested access to'
        : 'updated their access request for'
    const lines = [
      `${user.name} (${user.login}) ${action} Forms Lab (deployment: ${deployment})`,
      `Email: ${email ?? 'no verified email'}`,
    ]
    if (profile?.company) lines.push(`Company: ${profile.company}`)
    if (note) lines.push(`Note: ${note}`)
    else if (kind === 'updated') lines.push('Note: (removed)')
    return lines.join('\n')
  }

  /** Best-effort Slack alert; access lists are per-deployment, so name the branch and link to its admin page. */
  async function notifyAccessRequest(
    c: Context,
    user: { login: string; name: string },
    note: string | null,
    kind: 'requested' | 'updated',
  ): Promise<void> {
    try {
      const { notifyEvent } = await import('../../../../services/notifications')
      const deployment = getDeploymentName()
      await notifyEvent({
        type:
          kind === 'requested' ? 'access.requested' : 'access.request-updated',
        title:
          kind === 'requested'
            ? `Access requested by @${user.login} on ${deployment}`
            : `Access request updated by @${user.login} on ${deployment}`,
        status: 'info',
        details: requestDetails(user, deployment, note, kind),
        url: `${getExternalOrigin(c.req)}${resolveUrl('/admin/users')}`,
      })
    } catch {
      // Notification failure should not block the request
    }
  }

  // GET /auth/signin - Redirect to GitHub OAuth
  auth.get('/signin', (c) => {
    const clientId = process.env.GITHUB_CLIENT_ID
    if (!clientId) {
      return c.redirect(resolveUrl('/?error=config'))
    }

    const returnTo = c.req.query('returnTo') || resolveUrl('/')
    // Prevent open redirect — only allow internal paths
    const safeReturnTo =
      returnTo.startsWith('/') && !returnTo.startsWith('//')
        ? returnTo
        : resolveUrl('/')
    const state = JSON.stringify({ returnTo: safeReturnTo })

    // Build absolute callback URL from the current request so it works
    // under any base path (e.g., /main/auth/callback, /story-2/auth/callback)
    const callbackUrl = `${getExternalOrigin(c.req)}${resolveUrl('/auth/callback')}`

    const authUrl = new URL('https://github.com/login/oauth/authorize')
    authUrl.searchParams.set('client_id', clientId)
    authUrl.searchParams.set('redirect_uri', callbackUrl)
    // `user:email` is required to check the user's verified email
    // domain against ALLOWED_EMAIL_DOMAINS; `read:org` remains for
    // the legacy org-membership path.
    authUrl.searchParams.set('scope', 'read:user read:org user:email')
    authUrl.searchParams.set('state', state)

    return c.redirect(authUrl.toString())
  })

  // GET /auth/callback - Handle OAuth callback
  auth.get('/callback', async (c) => {
    const code = c.req.query('code')
    const stateParam = c.req.query('state')

    if (!code || !stateParam) {
      return c.redirect(resolveUrl('/?error=invalid_request'))
    }

    const clientId = process.env.GITHUB_CLIENT_ID
    const clientSecret = process.env.GITHUB_CLIENT_SECRET
    const sessionSecret = process.env.SESSION_SECRET

    if (!clientId || !clientSecret || !sessionSecret) {
      return c.redirect(resolveUrl('/?error=config'))
    }

    let state: { returnTo?: string }
    try {
      state = JSON.parse(stateParam)
    } catch {
      return c.redirect(resolveUrl('/?error=invalid_state'))
    }

    try {
      // Build callback URL to match what was sent during authorization
      const callbackUrl = `${getExternalOrigin(c.req)}${resolveUrl('/auth/callback')}`

      // Exchange code for token
      const token = await exchangeCodeForToken(
        code,
        clientId,
        clientSecret,
        callbackUrl,
      )

      // Fetch user profile
      const ghUser = await fetchUserProfile(token)

      // Fetch emails once for every user: saved as contact details and
      // reused for the domain check below. A failure means "no emails".
      const emails = await fetchUserEmails(token).catch((error) => {
        console.warn('Email fetch failed:', error)
        return []
      })

      // --- Three-layer authorization ---
      // Layer 1: env var bypass
      const allowedUsers = (process.env.ALLOWED_USERS ?? 'danielnaab')
        .split(',')
        .map((u) => u.trim())
        .filter(Boolean)

      if (allowedUsers.includes(ghUser.login)) {
        // Env-var user: auto-approve and record
        accessStore.setApproved(ghUser.login, 'env')
      } else {
        // Layer 2: domain bypass
        const allowedDomains = (
          process.env.ALLOWED_EMAIL_DOMAINS ?? 'flexion.us'
        )
          .split(',')
          .map((d) => d.trim())
          .filter(Boolean)
        // Policy: flexion.us is always auto-approved regardless of config.
        // This is intentional — org users should never need manual approval.
        if (
          !allowedDomains.map((d) => d.toLowerCase()).includes('flexion.us')
        ) {
          allowedDomains.push('flexion.us')
        }

        if (hasAllowedEmailDomain(emails, allowedDomains)) {
          accessStore.setApproved(ghUser.login, 'domain')
        } else {
          // Layer 3: database lookup
          const entry = accessStore.get(ghUser.login)

          if (!entry) {
            // New external user — persist profile, set session so
            // request-access page knows who they are, redirect
            userStore.saveGitHubProfile(ghUser, emails)
            await startRequesterSession(c, ghUser, sessionSecret)
            return c.redirect(resolveUrl('/auth/request-access'))
          }

          if (entry.status === 'pending') {
            // Keep contact details current while the request waits, so
            // requests made before details were captured get them too.
            // The session lets the status page show and update the request.
            userStore.saveGitHubProfile(ghUser, emails)
            await startRequesterSession(c, ghUser, sessionSecret)
            return c.redirect(resolveUrl('/auth/access-pending'))
          }

          if (entry.status === 'revoked') {
            console.log(
              `Authorization denied for revoked user: ${ghUser.login}`,
            )
            return c.redirect(resolveUrl('/auth/access-denied'))
          }

          // entry.status === 'approved' — fall through to session creation
        }
      }

      // Persist user profile and emails
      userStore.saveGitHubProfile(ghUser, emails)

      // Create session
      const sessionData = {
        login: ghUser.login,
        name: ghUser.name ?? ghUser.login,
        avatarUrl: ghUser.avatar_url,
      }

      const encryptedSession = await encryptSession(sessionData, sessionSecret)

      setCookie(c, COOKIE_NAME, encryptedSession, {
        httpOnly: true,
        secure: true,
        sameSite: 'Lax',
        maxAge: COOKIE_MAX_AGE,
        path: '/',
      })

      options?.activityStore?.track({
        eventType: 'sign_in',
        userId: ghUser.login,
      })

      const returnTo = state.returnTo || resolveUrl('/')
      // Prevent open redirect — only allow internal paths
      const safeReturnTo =
        returnTo.startsWith('/') && !returnTo.startsWith('//')
          ? returnTo
          : resolveUrl('/')
      return c.redirect(safeReturnTo)
    } catch (error) {
      console.error('OAuth callback error:', error)
      return c.redirect(resolveUrl('/?error=auth_failed'))
    }
  })

  // POST /auth/signout - Clear session
  auth.post('/signout', (c) => {
    deleteCookie(c, COOKIE_NAME)
    return c.redirect(resolveUrl('/'))
  })

  // GET /auth/request-access — blank form for users with no entry yet.
  // Requesters (signed in but not approved) are only visible on these auth
  // pages; the session reader treats them as signed out everywhere else.
  auth.get('/request-access', (c) => {
    const user = c.get('requester') ?? c.get('user')
    const entry = user ? accessStore.get(user.login) : null
    if (entry) return redirectForStatus(c, entry.status)
    return c.html(
      <Layout currentSection="home" user={user}>
        <RequestAccessPage user={user} />
      </Layout>,
    )
  })

  // POST /auth/request-access — records a new request, or updates the
  // note of a pending one. Approved and revoked users change nothing.
  auth.post('/request-access', async (c) => {
    const user = c.get('requester') ?? c.get('user')
    if (!user) {
      return c.redirect(resolveUrl('/auth/signin'))
    }
    const entry = accessStore.get(user.login)
    if (entry && entry.status !== 'pending') {
      return redirectForStatus(c, entry.status)
    }

    const body = await c.req.parseBody()
    const note = parseNote(body.note)

    if (!entry) {
      accessStore.requestAccess(user.login, note)
      await notifyAccessRequest(c, user, note, 'requested')
    } else if (note !== entry.note) {
      accessStore.updateNote(user.login, note)
      await notifyAccessRequest(c, user, note, 'updated')
    }

    // Clear the temporary session — they don't have access yet. Signing in
    // again brings them back to their request's status page.
    deleteCookie(c, COOKIE_NAME)
    return c.redirect(
      resolveUrl(
        entry ? '/auth/access-pending?updated=1' : '/auth/access-pending',
      ),
    )
  })

  // GET /auth/access-pending — a pending requester's own status and note;
  // a generic message for anyone else.
  auth.get('/access-pending', (c) => {
    const user = c.get('user')
    const entry = user ? accessStore.get(user.login) : null
    let request: PendingRequestView | null = null
    if (user && entry?.status === 'pending') {
      const profile = userStore.get(user.login)
      request = {
        submittedDate: formatDate(entry.requestedAt),
        contactEmail: profile ? contactEmail(profile) : null,
        note: entry.note,
      }
    }
    return c.html(
      <Layout currentSection="home" user={request ? user : null}>
        <AccessPendingPage
          request={request}
          updated={c.req.query('updated') === '1'}
        />
      </Layout>,
    )
  })

  // GET /auth/access-denied
  auth.get('/access-denied', (c) => {
    return c.html(
      <Layout currentSection="home" user={null}>
        <AccessDeniedPage />
      </Layout>,
    )
  })

  return auth
}
