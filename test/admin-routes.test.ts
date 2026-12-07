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

function buildApp() {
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
    createAdminRoutes(accessStore, userStore, { projectStore, activityStore }),
  )
  return { app, accessStore, userStore, projectStore, activityStore }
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
})
