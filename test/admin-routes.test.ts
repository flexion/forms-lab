import { afterEach, describe, expect, it } from 'bun:test'
import { unlinkSync } from 'node:fs'
import { Hono } from 'hono'
import { sessionReader } from '../src/entrypoints/app/middleware/auth'
import { createAdminRoutes } from '../src/entrypoints/app/routes/admin/index'
import { createActivityStore } from '../src/services/activity'
import {
  COOKIE_NAME,
  createAccessStore,
  createUserStore,
  encryptSession,
} from '../src/services/auth'
import type {
  EmailMessage,
  EmailResult,
  EmailSender,
} from '../src/services/email'
import { createProjectStore } from '../src/services/storage'

const TEST_DB = '/tmp/test-admin-routes.sqlite'
const ACTIVITY_DB = '/tmp/test-admin-routes-activity.sqlite'
const SECRET = 'test-secret-key-32-bytes-long!'

function cleanup() {
  for (const db of [TEST_DB, ACTIVITY_DB]) {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        unlinkSync(`${db}${suffix}`)
      } catch {
        /* ignore */
      }
    }
  }
}

async function adminCookie() {
  return encryptSession(
    {
      login: 'adminuser',
      name: 'Admin',
      avatarUrl: 'https://example.com/a.png',
    },
    SECRET,
  )
}

async function regularCookie() {
  return encryptSession(
    {
      login: 'regular',
      name: 'Regular',
      avatarUrl: 'https://example.com/a.png',
    },
    SECRET,
  )
}

/** Records every message; answers each send with `result`. */
function fakeEmailSender(result: EmailResult = { ok: true }) {
  const sent: EmailMessage[] = []
  const sender: EmailSender = {
    configured: true,
    async send(message) {
      sent.push(message)
      return result
    },
  }
  return { sender, sent }
}

function buildApp(emailSender: EmailSender = fakeEmailSender().sender) {
  const accessStore = createAccessStore(TEST_DB)
  const userStore = createUserStore(TEST_DB)
  const projectStore = createProjectStore(TEST_DB)
  const activityStore = createActivityStore(ACTIVITY_DB)
  const app = new Hono()
  process.env.SESSION_SECRET = SECRET
  process.env.ADMIN_USERS = 'adminuser'

  accessStore.setApproved('adminuser', 'admin')
  accessStore.setApproved('regular', 'admin')
  app.use('*', sessionReader(accessStore))
  app.route(
    '/admin',
    createAdminRoutes(accessStore, userStore, emailSender, {
      projectStore,
      activityStore,
    }),
  )
  return { app, accessStore, userStore, projectStore, activityStore }
}

/** A requester with a full GitHub profile and three addresses. */
function saveRequesterProfile(
  userStore: ReturnType<typeof createUserStore>,
  login = 'pendinguser',
) {
  userStore.saveGitHubProfile(
    {
      login,
      name: 'Pat Requester',
      avatar_url: 'https://example.com/p.png',
      id: 42,
      company: 'Acme Agency',
      location: 'Springfield',
      blog: 'pat.example.org',
      bio: 'Product designer for public benefits.',
      email: 'pat.public@example.com',
      twitter_username: 'pat_designs',
      html_url: `https://github.com/${login}`,
      created_at: '2015-06-01T00:00:00Z',
    },
    [
      {
        email: 'old@example.org',
        primary: false,
        verified: true,
        visibility: null,
      },
      {
        email: 'pat@example.gov',
        primary: true,
        verified: true,
        visibility: 'private',
      },
      {
        email: 'unverified@example.net',
        primary: false,
        verified: false,
        visibility: null,
      },
    ],
  )
}

async function postApprove(app: Hono, login: string) {
  const cookie = await adminCookie()
  return app.request('/admin/users/approve', {
    method: 'POST',
    headers: {
      Cookie: `${COOKIE_NAME}=${cookie}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'forms.example.com',
    },
    body: `login=${login}`,
  })
}

async function getAdminPage(app: Hono) {
  const cookie = await adminCookie()
  const res = await app.request('/admin/users', {
    headers: { Cookie: `${COOKIE_NAME}=${cookie}` },
  })
  return res.text()
}

describe('Admin Routes', () => {
  afterEach(cleanup)

  it('GET /admin/users returns 403 for non-admin', async () => {
    const { app } = buildApp()
    const cookie = await regularCookie()
    const res = await app.request('/admin/users', {
      headers: { Cookie: `${COOKIE_NAME}=${cookie}` },
    })
    expect(res.status).toBe(403)
  })

  it('GET /admin/users returns 200 for admin', async () => {
    const { app } = buildApp()
    const cookie = await adminCookie()
    const res = await app.request('/admin/users', {
      headers: { Cookie: `${COOKIE_NAME}=${cookie}` },
    })
    expect(res.status).toBe(200)
  })

  it('POST /admin/users/approve approves a pending user', async () => {
    const { app, accessStore } = buildApp()
    accessStore.requestAccess('pendinguser')

    const cookie = await adminCookie()
    const res = await app.request('/admin/users/approve', {
      method: 'POST',
      headers: {
        Cookie: `${COOKIE_NAME}=${cookie}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'login=pendinguser',
    })

    expect(res.status).toBe(302)
    expect(accessStore.get('pendinguser')?.status).toBe('approved')
    expect(accessStore.get('pendinguser')?.decidedBy).toBe('adminuser')
  })

  it('POST /admin/users/deny denies a pending user', async () => {
    const { app, accessStore } = buildApp()
    accessStore.requestAccess('pendinguser')

    const cookie = await adminCookie()
    const res = await app.request('/admin/users/deny', {
      method: 'POST',
      headers: {
        Cookie: `${COOKIE_NAME}=${cookie}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'login=pendinguser',
    })

    expect(res.status).toBe(302)
    expect(accessStore.get('pendinguser')?.status).toBe('revoked')
  })

  it('POST /admin/users/revoke revokes an approved user', async () => {
    const { app, accessStore } = buildApp()
    accessStore.setApproved('approveduser', 'admin')

    const cookie = await adminCookie()
    const res = await app.request('/admin/users/revoke', {
      method: 'POST',
      headers: {
        Cookie: `${COOKIE_NAME}=${cookie}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'login=approveduser',
    })

    expect(res.status).toBe(302)
    expect(accessStore.get('approveduser')?.status).toBe('revoked')
  })

  it('POST /admin/users/add adds a new approved user', async () => {
    const { app, accessStore } = buildApp()

    const cookie = await adminCookie()
    const res = await app.request('/admin/users/add', {
      method: 'POST',
      headers: {
        Cookie: `${COOKIE_NAME}=${cookie}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'login=newuser',
    })

    expect(res.status).toBe(302)
    const entry = accessStore.get('newuser')
    expect(entry?.status).toBe('approved')
    expect(entry?.source).toBe('admin')
  })

  describe('engagement', () => {
    async function adminPage(app: Hono): Promise<string> {
      const res = await app.request('/admin/users', {
        headers: { Cookie: `${COOKIE_NAME}=${await adminCookie()}` },
      })
      expect(res.status).toBe(200)
      return res.text()
    }

    /** The approved-table row for a login. */
    function rowFor(html: string, login: string): string {
      const rows = html.split('<tr').filter((r) => r.includes(`@${login}`))
      expect(rows.length).toBeGreaterThan(0)
      return rows[rows.length - 1]
    }

    it('flags an approved user who has not returned since approval', async () => {
      const { app, accessStore } = buildApp()
      accessStore.requestAccess('newcomer')
      accessStore.approve('newcomer', 'adminuser')

      const row = rowFor(await adminPage(app), 'newcomer')
      expect(row).toContain('Approved, not yet returned')
    })

    it('does not flag a user seen after approval', async () => {
      const { app, accessStore } = buildApp()
      accessStore.requestAccess('returner')
      accessStore.approve('returner', 'adminuser')
      accessStore.recordSeen('returner', Math.floor(Date.now() / 1000) + 5)

      const row = rowFor(await adminPage(app), 'returner')
      expect(row).not.toContain('Approved, not yet returned')
    })

    it('shows projects created and AI usage per user', async () => {
      const { app, accessStore, projectStore, activityStore } = buildApp()
      accessStore.setApproved('builder', 'admin')
      projectStore.create({ name: 'One', slug: 'one', createdBy: 'builder' })
      projectStore.create({ name: 'Two', slug: 'two', createdBy: 'builder' })
      activityStore.track({
        eventType: 'llm_call',
        userId: 'builder',
        operation: 'extract',
        metadata: {
          model: 'us.anthropic.claude-sonnet-4-20250514-v1:0',
          inputTokens: 1_000_000,
          outputTokens: 0,
        },
      })

      const row = rowFor(await adminPage(app), 'builder')
      expect(row).toContain('data-projects="2"')
      expect(row).toContain('1 call')
      expect(row).toContain('$3.00')
    })

    it('shows "Never" and "None" for a user with no sign-in or activity', async () => {
      const { app, accessStore } = buildApp()
      accessStore.setApproved('ghost', 'admin')

      const row = rowFor(await adminPage(app), 'ghost')
      expect(row.match(/>Never</g)?.length).toBe(2)
      expect(row).toContain('>None<')
    })

    it('does not count sign-ins or project events as AI calls', async () => {
      const { app, accessStore, activityStore } = buildApp()
      accessStore.setApproved('browser', 'admin')
      activityStore.track({ eventType: 'sign_in', userId: 'browser' })
      activityStore.track({ eventType: 'project_created', userId: 'browser' })

      const row = rowFor(await adminPage(app), 'browser')
      expect(row).toContain('>None<')
      expect(row).not.toContain('call')
    })

    it('shows the last sign-in recorded at OAuth time', async () => {
      const { app, accessStore, userStore } = buildApp()
      accessStore.setApproved('signer', 'admin')
      userStore.upsert({ login: 'signer', name: 'Signer', avatarUrl: '' })
      const signedInAt = userStore.get('signer')?.updatedAt ?? 0
      const iso = new Date(signedInAt * 1000).toISOString()

      const row = rowFor(await adminPage(app), 'signer')
      // Last sign-in and last active both show the sign-in time.
      expect(row.split(`<time datetime="${iso}"`).length - 1).toBe(2)
    })

    it('clears the badge once a pre-approval cookie is used after approval', async () => {
      const { app, accessStore } = buildApp()
      accessStore.requestAccess('requester')
      accessStore.approve('requester', 'adminuser')
      expect(rowFor(await adminPage(app), 'requester')).toContain(
        'Approved, not yet returned',
      )

      // Same cookie the request-access flow issued; no new sign-in.
      const cookie = await encryptSession(
        { login: 'requester', name: 'Requester', avatarUrl: '' },
        SECRET,
      )
      const visit = await app.request('/admin/users', {
        headers: { Cookie: `${COOKIE_NAME}=${cookie}` },
      })
      expect(visit.status).toBe(403) // not an admin, but the visit counts

      expect(rowFor(await adminPage(app), 'requester')).not.toContain(
        'Approved, not yet returned',
      )
    })
  })

  describe('approval email', () => {
    it('sends the approval email to the contact address', async () => {
      const { sender, sent } = fakeEmailSender()
      const { app, accessStore, userStore } = buildApp(sender)
      saveRequesterProfile(userStore)
      accessStore.requestAccess('pendinguser')

      const res = await postApprove(app, 'pendinguser')

      expect(res.status).toBe(302)
      expect(sent).toHaveLength(1)
      expect(sent[0].to).toBe('pat@example.gov')
      expect(sent[0].subject).toContain('access approved')
      expect(sent[0].text).toContain('https://forms.example.com/')
      expect(sent[0].text).toContain('Pat Requester')
    })

    it('records when the email was sent', async () => {
      const { app, accessStore, userStore } = buildApp()
      saveRequesterProfile(userStore)
      accessStore.requestAccess('pendinguser')

      const before = Math.floor(Date.now() / 1000)
      await postApprove(app, 'pendinguser')

      const entry = accessStore.get('pendinguser')
      expect(entry?.approvalEmailSentAt).toBeGreaterThanOrEqual(before)
      expect(entry?.approvalEmailError).toBeNull()
    })

    it('records a failed send and still approves the user', async () => {
      const { sender } = fakeEmailSender({ ok: false, error: 'SES throttled' })
      const { app, accessStore, userStore } = buildApp(sender)
      saveRequesterProfile(userStore)
      accessStore.requestAccess('pendinguser')

      const res = await postApprove(app, 'pendinguser')

      expect(res.status).toBe(302)
      const entry = accessStore.get('pendinguser')
      expect(entry?.status).toBe('approved')
      expect(entry?.approvalEmailError).toBe('SES throttled')
      expect(entry?.approvalEmailSentAt).toBeNull()
    })

    it('records an error and sends nothing when there is no verified email', async () => {
      const { sender, sent } = fakeEmailSender()
      const { app, accessStore, userStore } = buildApp(sender)
      userStore.saveGitHubProfile(
        { login: 'noemail', name: null, avatar_url: 'https://e.com/a.png' },
        [
          {
            email: 'x@example.net',
            primary: true,
            verified: false,
            visibility: null,
          },
        ],
      )
      accessStore.requestAccess('noemail')

      await postApprove(app, 'noemail')

      expect(sent).toHaveLength(0)
      const entry = accessStore.get('noemail')
      expect(entry?.status).toBe('approved')
      expect(entry?.approvalEmailError).toBe('no verified email on file')
    })

    it('records an error when the user has no profile at all', async () => {
      const { sender, sent } = fakeEmailSender()
      const { app, accessStore } = buildApp(sender)
      accessStore.requestAccess('ghost')

      await postApprove(app, 'ghost')

      expect(sent).toHaveLength(0)
      expect(accessStore.get('ghost')?.approvalEmailError).toBe(
        'no verified email on file',
      )
    })

    it('sends nothing for an unknown login', async () => {
      const { sender, sent } = fakeEmailSender()
      const { app, accessStore, userStore } = buildApp(sender)
      saveRequesterProfile(userStore, 'stranger')

      const res = await postApprove(app, 'stranger')

      expect(res.status).toBe(302)
      expect(sent).toHaveLength(0)
      expect(accessStore.get('stranger')).toBeNull()
    })

    it('sends nothing when the user is already approved', async () => {
      const { sender, sent } = fakeEmailSender()
      const { app, accessStore, userStore } = buildApp(sender)
      saveRequesterProfile(userStore)
      accessStore.setApproved('pendinguser', 'admin')

      await postApprove(app, 'pendinguser')

      expect(sent).toHaveLength(0)
    })

    it('sends when re-approving a revoked user', async () => {
      const { sender, sent } = fakeEmailSender()
      const { app, accessStore, userStore } = buildApp(sender)
      saveRequesterProfile(userStore)
      accessStore.requestAccess('pendinguser')
      accessStore.deny('pendinguser', 'adminuser')

      await postApprove(app, 'pendinguser')

      expect(sent).toHaveLength(1)
      expect(accessStore.get('pendinguser')?.status).toBe('approved')
    })
  })

  describe('admin page contact details', () => {
    it('shows the contact email, other emails with flags and profile details', async () => {
      const { app, accessStore, userStore } = buildApp()
      saveRequesterProfile(userStore)
      accessStore.requestAccess('pendinguser', 'I work on benefits forms.')

      const html = await getAdminPage(app)

      expect(html).toContain('href="mailto:pat@example.gov"')
      expect(html).toContain('old@example.org')
      expect(html).toContain('unverified@example.net')
      expect(html).toContain('Primary')
      expect(html).toContain('Verified')
      expect(html).toContain('Unverified')
      expect(html).toContain('Acme Agency')
      expect(html).toContain('Springfield')
      expect(html).toContain('href="https://pat.example.org"')
      expect(html).toContain('href="https://github.com/pendinguser"')
      expect(html).toContain('2015')
      expect(html).toContain('Product designer for public benefits.')
      expect(html).toContain('href="mailto:pat.public@example.com"')
      expect(html).toContain('href="https://x.com/pat_designs"')
      expect(html).toContain('I work on benefits forms.')
    })

    it('escapes the note and keeps its line breaks', async () => {
      const { app, accessStore, userStore } = buildApp()
      saveRequesterProfile(userStore)
      accessStore.requestAccess(
        'pendinguser',
        'line one\n<script>alert(1)</script>',
      )

      const html = await getAdminPage(app)

      expect(html).not.toContain('<script>alert(1)</script>')
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
      expect(html).toContain('line one\n')
    })

    it('does not link a blog URL with a non-http scheme', async () => {
      const { app, accessStore, userStore } = buildApp()
      userStore.saveGitHubProfile(
        {
          login: 'sneaky',
          name: 'Sneaky',
          avatar_url: 'https://e.com/a.png',
          blog: 'javascript:alert(1)',
        },
        [],
      )
      accessStore.requestAccess('sneaky')

      const html = await getAdminPage(app)

      expect(html).not.toContain('href="javascript:')
      expect(html).toContain('No verified email')
    })

    it('shows when the approval email was sent', async () => {
      const { app, accessStore, userStore } = buildApp()
      saveRequesterProfile(userStore)
      accessStore.requestAccess('pendinguser')
      accessStore.approve('pendinguser', 'adminuser')
      accessStore.recordApprovalEmail('pendinguser', {
        sentAt: Date.UTC(2026, 11, 4, 12) / 1000,
      })

      const html = await getAdminPage(app)

      expect(html).toContain('Approval email sent')
      expect(html).toContain('2026')
    })

    it('shows why the approval email was not sent', async () => {
      const { app, accessStore, userStore } = buildApp()
      saveRequesterProfile(userStore)
      accessStore.requestAccess('pendinguser')
      accessStore.approve('pendinguser', 'adminuser')
      accessStore.recordApprovalEmail('pendinguser', {
        error: 'email not configured',
      })

      const html = await getAdminPage(app)

      expect(html).toContain('Approval email not sent: email not configured')
    })
  })
})
