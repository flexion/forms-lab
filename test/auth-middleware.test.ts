import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { unlinkSync } from 'node:fs'
import { Hono } from 'hono'
import {
  requireAdmin,
  requireAuth,
  sessionReader,
} from '../src/entrypoints/app/middleware/auth'
import {
  type AccessStore,
  COOKIE_NAME,
  createAccessStore,
  encryptSession,
} from '../src/services/auth'

const TEST_DB = '/tmp/test-auth-middleware-access.sqlite'
const SECRET = 'test-secret-key-32-bytes-long!'

/** Access store with the given logins pre-approved. */
function approvedStore(...logins: string[]): AccessStore {
  const store = createAccessStore(':memory:')
  for (const login of logins) store.setApproved(login, 'admin')
  return store
}

async function cookieFor(login: string): Promise<string> {
  const session = await encryptSession(
    { login, name: login, avatarUrl: '' },
    SECRET,
  )
  return `${COOKIE_NAME}=${session}`
}

/** App that echoes the resolved `user` and `requester` context values. */
function echoApp(store: AccessStore) {
  const app = new Hono()
  app.use('*', sessionReader(store))
  app.get('/test', (c) =>
    c.json({ user: c.get('user'), requester: c.get('requester') ?? null }),
  )
  return app
}

afterEach(() => {
  try {
    unlinkSync(TEST_DB)
  } catch {
    // file may not exist, ignore
  }
})

describe('Auth Middleware', () => {
  describe('sessionReader', () => {
    it('sets user context from valid session cookie', async () => {
      const app = new Hono()
      const secret = 'test-secret-key-32-bytes-long!'
      process.env.SESSION_SECRET = secret

      app.use('*', sessionReader(approvedStore('testuser')))
      app.get('/test', (c) => {
        const user = c.get('user')
        return c.json({ user })
      })

      const sessionCookie = await encryptSession(
        {
          login: 'testuser',
          name: 'Test User',
          avatarUrl: 'https://example.com/avatar.png',
        },
        secret,
      )

      const res = await app.request('/test', {
        headers: {
          Cookie: `${COOKIE_NAME}=${sessionCookie}`,
        },
      })

      expect(res.status).toBe(200)
      const data = await res.json()
      expect(data.user).toEqual({
        login: 'testuser',
        name: 'Test User',
        avatarUrl: 'https://example.com/avatar.png',
      })
    })

    it('sets user to null when no cookie present', async () => {
      const app = new Hono()
      process.env.SESSION_SECRET = 'test-secret-key-32-bytes-long!'

      app.use('*', sessionReader(approvedStore()))
      app.get('/test', (c) => {
        const user = c.get('user')
        return c.json({ user })
      })

      const res = await app.request('/test')
      expect(res.status).toBe(200)
      const data = await res.json()
      expect(data.user).toBeNull()
    })

    it('sets user to null for invalid cookie', async () => {
      const app = new Hono()
      process.env.SESSION_SECRET = 'test-secret-key-32-bytes-long!'

      app.use('*', sessionReader(approvedStore()))
      app.get('/test', (c) => {
        const user = c.get('user')
        return c.json({ user })
      })

      const res = await app.request('/test', {
        headers: {
          Cookie: `${COOKIE_NAME}=invalid-encrypted-data`,
        },
      })

      expect(res.status).toBe(200)
      const data = await res.json()
      expect(data.user).toBeNull()
    })
  })

  describe('requireAuth', () => {
    it('allows access when user is authenticated', async () => {
      const app = new Hono()
      const secret = 'test-secret-key-32-bytes-long!'
      process.env.SESSION_SECRET = secret

      app.use('*', sessionReader(approvedStore('testuser')))
      app.use('/protected', requireAuth())
      app.get('/protected', (c) => c.text('success'))

      const sessionCookie = await encryptSession(
        {
          login: 'testuser',
          name: 'Test User',
          avatarUrl: 'https://example.com/avatar.png',
        },
        secret,
      )

      const res = await app.request('/protected', {
        headers: {
          Cookie: `${COOKIE_NAME}=${sessionCookie}`,
        },
      })

      expect(res.status).toBe(200)
      expect(await res.text()).toBe('success')
    })

    it('redirects to signin when user is not authenticated', async () => {
      const app = new Hono()
      process.env.SESSION_SECRET = 'test-secret-key-32-bytes-long!'

      app.use('*', sessionReader(approvedStore('testuser')))
      app.use('/protected', requireAuth())
      app.get('/protected', (c) => c.text('success'))

      const res = await app.request('/protected')

      expect(res.status).toBe(302)
      expect(res.headers.get('Location')).toBe(
        '/auth/signin?returnTo=%2Fprotected',
      )
    })

    it('preserves query string in returnTo parameter', async () => {
      const app = new Hono()
      process.env.SESSION_SECRET = 'test-secret-key-32-bytes-long!'

      app.use('*', sessionReader(approvedStore('testuser')))
      app.use('/protected', requireAuth())
      app.get('/protected', (c) => c.text('success'))

      const res = await app.request('/protected?foo=bar&baz=qux')

      expect(res.status).toBe(302)
      expect(res.headers.get('Location')).toBe(
        '/auth/signin?returnTo=%2Fprotected%3Ffoo%3Dbar%26baz%3Dqux',
      )
    })
  })

  describe('requireAuth with access store', () => {
    it('clears session and redirects when user access is revoked', async () => {
      const app = new Hono()
      const secret = 'test-secret-key-32-bytes-long!'
      process.env.SESSION_SECRET = secret

      const store = createAccessStore(TEST_DB)
      store.requestAccess('revokeduser')
      store.approve('revokeduser', 'admin')
      store.revoke('revokeduser', 'admin')

      app.use('*', sessionReader(store))
      app.use('/protected', requireAuth())
      app.get('/protected', (c) => c.text('success'))

      const sessionCookie = await encryptSession(
        {
          login: 'revokeduser',
          name: 'Revoked User',
          avatarUrl: 'https://example.com/avatar.png',
        },
        secret,
      )

      const res = await app.request('/protected', {
        headers: {
          Cookie: `${COOKIE_NAME}=${sessionCookie}`,
        },
      })

      expect(res.status).toBe(302)
      expect(res.headers.get('Location')).toContain('/auth/signin')
    })

    it('allows access when user is approved', async () => {
      const app = new Hono()
      const secret = 'test-secret-key-32-bytes-long!'
      process.env.SESSION_SECRET = secret

      const store = createAccessStore(TEST_DB)
      store.setApproved('approveduser', 'domain')

      app.use('*', sessionReader(store))
      app.use('/protected', requireAuth())
      app.get('/protected', (c) => c.text('success'))

      const sessionCookie = await encryptSession(
        {
          login: 'approveduser',
          name: 'Approved User',
          avatarUrl: 'https://example.com/avatar.png',
        },
        secret,
      )

      const res = await app.request('/protected', {
        headers: {
          Cookie: `${COOKIE_NAME}=${sessionCookie}`,
        },
      })

      expect(res.status).toBe(200)
      expect(await res.text()).toBe('success')
    })

    it('redirects a signed-in user with no access entry', async () => {
      const app = new Hono()
      process.env.SESSION_SECRET = SECRET
      delete process.env.ALLOWED_USERS

      app.use('*', sessionReader(approvedStore('testuser')))
      app.use('/protected', requireAuth())
      app.get('/protected', (c) => c.text('success'))

      const res = await app.request('/protected', {
        headers: { Cookie: await cookieFor('anyuser') },
      })

      expect(res.status).toBe(302)
      expect(res.headers.get('Location')).toContain('/auth/signin')
    })
  })

  describe('sessionReader access resolution', () => {
    let savedAllowedUsers: string | undefined
    beforeEach(() => {
      process.env.SESSION_SECRET = SECRET
      savedAllowedUsers = process.env.ALLOWED_USERS
      process.env.ALLOWED_USERS = 'envuser'
    })
    afterEach(() => {
      if (savedAllowedUsers === undefined) delete process.env.ALLOWED_USERS
      else process.env.ALLOWED_USERS = savedAllowedUsers
    })

    it('sets user for an approved login', async () => {
      const store = createAccessStore(':memory:')
      store.requestAccess('maya')
      store.approve('maya', 'admin')

      const res = await echoApp(store).request('/test', {
        headers: { Cookie: await cookieFor('maya') },
      })
      const data = await res.json()
      expect(data.user?.login).toBe('maya')
      expect(data.requester).toBeNull()
    })

    it('demotes a pending requester to requester', async () => {
      const store = createAccessStore(':memory:')
      store.requestAccess('pendinguser')

      const res = await echoApp(store).request('/test', {
        headers: { Cookie: await cookieFor('pendinguser') },
      })
      const data = await res.json()
      expect(data.user).toBeNull()
      expect(data.requester?.login).toBe('pendinguser')
      expect(res.headers.get('Set-Cookie')).toBeNull()
    })

    it('demotes a user with no access entry to requester', async () => {
      const res = await echoApp(createAccessStore(':memory:')).request(
        '/test',
        { headers: { Cookie: await cookieFor('newcomer') } },
      )
      const data = await res.json()
      expect(data.user).toBeNull()
      expect(data.requester?.login).toBe('newcomer')
    })

    it('signs out a revoked user and clears the cookie', async () => {
      const store = createAccessStore(':memory:')
      store.setApproved('baduser', 'admin')
      store.revoke('baduser', 'admin')

      const res = await echoApp(store).request('/test', {
        headers: { Cookie: await cookieFor('baduser') },
      })
      const data = await res.json()
      expect(data.user).toBeNull()
      expect(data.requester).toBeNull()
      expect(res.headers.get('Set-Cookie')).toContain(`${COOKIE_NAME}=;`)
    })

    it('treats an ALLOWED_USERS login without an entry as approved', async () => {
      const res = await echoApp(createAccessStore(':memory:')).request(
        '/test',
        { headers: { Cookie: await cookieFor('envuser') } },
      )
      const data = await res.json()
      expect(data.user?.login).toBe('envuser')
    })

    it('does not let ALLOWED_USERS override an explicit revocation', async () => {
      const store = createAccessStore(':memory:')
      store.setApproved('envuser', 'env')
      store.revoke('envuser', 'admin')

      const res = await echoApp(store).request('/test', {
        headers: { Cookie: await cookieFor('envuser') },
      })
      const data = await res.json()
      expect(data.user).toBeNull()
    })
  })

  describe('requireAdmin', () => {
    it('allows access for admin users', async () => {
      const app = new Hono()
      const secret = 'test-secret-key-32-bytes-long!'
      process.env.SESSION_SECRET = secret
      process.env.ADMIN_USERS = 'adminuser'

      app.use(
        '*',
        sessionReader(approvedStore('adminuser', 'regularuser', 'danielnaab')),
      )
      app.use('/admin', requireAdmin())
      app.get('/admin', (c) => c.text('admin access'))

      const sessionCookie = await encryptSession(
        {
          login: 'adminuser',
          name: 'Admin User',
          avatarUrl: 'https://example.com/avatar.png',
        },
        secret,
      )

      const res = await app.request('/admin', {
        headers: {
          Cookie: `${COOKIE_NAME}=${sessionCookie}`,
        },
      })

      expect(res.status).toBe(200)
      expect(await res.text()).toBe('admin access')
    })

    it('returns 403 for non-admin users', async () => {
      const app = new Hono()
      const secret = 'test-secret-key-32-bytes-long!'
      process.env.SESSION_SECRET = secret
      process.env.ADMIN_USERS = 'adminuser'

      app.use(
        '*',
        sessionReader(approvedStore('adminuser', 'regularuser', 'danielnaab')),
      )
      app.use('/admin', requireAdmin())
      app.get('/admin', (c) => c.text('admin access'))

      const sessionCookie = await encryptSession(
        {
          login: 'regularuser',
          name: 'Regular User',
          avatarUrl: 'https://example.com/avatar.png',
        },
        secret,
      )

      const res = await app.request('/admin', {
        headers: {
          Cookie: `${COOKIE_NAME}=${sessionCookie}`,
        },
      })

      expect(res.status).toBe(403)
    })

    it('defaults ADMIN_USERS to danielnaab', async () => {
      const app = new Hono()
      const secret = 'test-secret-key-32-bytes-long!'
      process.env.SESSION_SECRET = secret
      delete process.env.ADMIN_USERS

      app.use(
        '*',
        sessionReader(approvedStore('adminuser', 'regularuser', 'danielnaab')),
      )
      app.use('/admin', requireAdmin())
      app.get('/admin', (c) => c.text('admin access'))

      const sessionCookie = await encryptSession(
        {
          login: 'danielnaab',
          name: 'Daniel Naab',
          avatarUrl: 'https://example.com/avatar.png',
        },
        secret,
      )

      const res = await app.request('/admin', {
        headers: {
          Cookie: `${COOKIE_NAME}=${sessionCookie}`,
        },
      })

      expect(res.status).toBe(200)
      expect(await res.text()).toBe('admin access')
    })
  })

  describe('sessionReader last seen', () => {
    beforeEach(() => {
      process.env.SESSION_SECRET = SECRET
    })

    it('records last seen for an approved user returning on a cookie', async () => {
      const store = approvedStore('alice')
      const res = await echoApp(store).request('/test', {
        headers: { Cookie: await cookieFor('alice') },
      })
      expect(res.status).toBe(200)
      const now = Math.floor(Date.now() / 1000)
      expect(store.get('alice')?.lastSeenAt).toBeGreaterThanOrEqual(now - 2)
      expect(store.get('alice')?.lastSeenAt).toBeLessThanOrEqual(now)
    })

    it('does not record last seen for a pending requester', async () => {
      const store = createAccessStore(':memory:')
      store.requestAccess('bob')
      await echoApp(store).request('/test', {
        headers: { Cookie: await cookieFor('bob') },
      })
      expect(store.get('bob')?.lastSeenAt).toBeNull()
    })

    it('does not record last seen for a revoked user', async () => {
      const store = approvedStore('carol')
      store.revoke('carol', 'admin')
      await echoApp(store).request('/test', {
        headers: { Cookie: await cookieFor('carol') },
      })
      expect(store.get('carol')?.lastSeenAt).toBeNull()
    })

    it('skips the write when last seen is recent', async () => {
      const store = approvedStore('alice')
      const recent = Math.floor(Date.now() / 1000) - 60
      store.recordSeen('alice', recent)
      await echoApp(store).request('/test', {
        headers: { Cookie: await cookieFor('alice') },
      })
      expect(store.get('alice')?.lastSeenAt).toBe(recent)
    })
  })
})
