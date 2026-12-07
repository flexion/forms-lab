import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { Hono } from 'hono'
import { sessionReader } from '../src/entrypoints/app/middleware/auth'
import { createAuthRoutes } from '../src/entrypoints/app/routes/auth'
import type { AccessStore, GitHubUser, UserStore } from '../src/services/auth'
import { COOKIE_NAME, encryptSession } from '../src/services/auth'

describe('Auth Routes', () => {
  let app: Hono
  let originalEnv: NodeJS.ProcessEnv
  let originalFetch: typeof global.fetch
  let mockUserStore: UserStore
  let mockAccessStore: AccessStore

  beforeEach(() => {
    // Save original environment and fetch
    originalEnv = { ...process.env }
    originalFetch = global.fetch

    // Set up test environment
    process.env.GITHUB_CLIENT_ID = 'test_client_id'
    process.env.GITHUB_CLIENT_SECRET = 'test_client_secret'
    process.env.SESSION_SECRET = 'test-secret-key-32-bytes-long!'
    process.env.ALLOWED_USERS = 'testuser'

    // Create mock UserStore
    mockUserStore = {
      upsert: mock(() => {}),
      get: mock(() => null),
      exists: mock(() => false),
    }

    // Create mock AccessStore
    mockAccessStore = {
      get: mock(() => null),
      requestAccess: mock(() => {}),
      recordSeen: mock(() => {}),
      approve: mock(() => {}),
      deny: mock(() => {}),
      revoke: mock(() => {}),
      setApproved: mock(() => {}),
      listByStatus: mock(() => []),
    }

    // Create app
    app = new Hono()
    app.use('*', sessionReader(mockAccessStore))
    app.route('/auth', createAuthRoutes(mockUserStore, mockAccessStore))
  })

  afterEach(() => {
    // Restore original environment and fetch
    process.env = originalEnv
    global.fetch = originalFetch
  })

  describe('GET /auth/signin', () => {
    it('redirects to GitHub OAuth with correct parameters', async () => {
      const res = await app.request('/auth/signin')

      expect(res.status).toBe(302)
      const location = res.headers.get('Location')
      expect(location).toBeDefined()

      if (!location) throw new Error('Location header not set')
      const url = new URL(location)
      expect(url.origin).toBe('https://github.com')
      expect(url.pathname).toBe('/login/oauth/authorize')
      expect(url.searchParams.get('client_id')).toBe('test_client_id')
      expect(url.searchParams.get('scope')).toBe(
        'read:user read:org user:email',
      )
      expect(url.searchParams.get('state')).toBeTruthy()
    })

    it('includes returnTo in state parameter', async () => {
      const res = await app.request('/auth/signin?returnTo=%2Fprojects')

      expect(res.status).toBe(302)
      const location = res.headers.get('Location')
      if (!location) throw new Error('Location header not set')
      const url = new URL(location)
      const state = url.searchParams.get('state')

      expect(state).toContain('returnTo')
    })
  })

  describe('GET /auth/callback', () => {
    it('creates session and redirects for authorized user', async () => {
      const mockUser: GitHubUser = {
        login: 'testuser',
        name: 'Test User',
        avatar_url: 'https://example.com/avatar.png',
      }

      let _callCount = 0
      const mockFetch = mock(async (url: string | URL) => {
        _callCount++
        if (
          url.toString() === 'https://github.com/login/oauth/access_token' ||
          (typeof url === 'object' &&
            url.href === 'https://github.com/login/oauth/access_token')
        ) {
          return new Response(
            JSON.stringify({ access_token: 'gho_test_token' }),
            {
              status: 200,
            },
          )
        }
        if (
          url.toString() === 'https://api.github.com/user' ||
          (typeof url === 'object' &&
            url.href === 'https://api.github.com/user')
        ) {
          return new Response(JSON.stringify(mockUser), { status: 200 })
        }
        return new Response('', { status: 404 })
      })
      // biome-ignore lint/suspicious/noExplicitAny: Mock type doesn't match global.fetch signature
      global.fetch = mockFetch as any

      const state = encodeURIComponent(
        JSON.stringify({ returnTo: '/projects' }),
      )
      const res = await app.request(
        `/auth/callback?code=test_code&state=${state}`,
      )

      expect(res.status).toBe(302)
      expect(res.headers.get('Location')).toBe('/projects')

      const cookie = res.headers.get('Set-Cookie')
      expect(cookie).toContain(COOKIE_NAME)
      expect(cookie).toContain('HttpOnly')
      expect(cookie).toContain('Secure')
      expect(cookie).toContain('SameSite=Lax')

      // Verify user was persisted
      expect(mockUserStore.upsert).toHaveBeenCalledWith({
        login: 'testuser',
        name: 'Test User',
        avatarUrl: 'https://example.com/avatar.png',
      })
    })

    it('redirects to request-access for unauthorized user', async () => {
      const mockUser: GitHubUser = {
        login: 'unauthorized',
        name: 'Unauthorized User',
        avatar_url: 'https://example.com/avatar.png',
      }

      const mockFetch2 = mock(async (url: string | URL) => {
        if (
          url.toString() === 'https://github.com/login/oauth/access_token' ||
          (typeof url === 'object' &&
            url.href === 'https://github.com/login/oauth/access_token')
        ) {
          return new Response(
            JSON.stringify({ access_token: 'gho_test_token' }),
            {
              status: 200,
            },
          )
        }
        if (
          url.toString() === 'https://api.github.com/user' ||
          (typeof url === 'object' &&
            url.href === 'https://api.github.com/user')
        ) {
          return new Response(JSON.stringify(mockUser), { status: 200 })
        }
        return new Response('', { status: 404 })
      })
      // biome-ignore lint/suspicious/noExplicitAny: Mock type doesn't match global.fetch signature
      global.fetch = mockFetch2 as any

      const state = encodeURIComponent(
        JSON.stringify({ returnTo: '/projects' }),
      )
      const res = await app.request(
        `/auth/callback?code=test_code&state=${state}`,
      )

      expect(res.status).toBe(302)
      expect(res.headers.get('Location')).toBe('/auth/request-access')

      // User gets a temporary session so request-access page knows who they are
      const cookie = res.headers.get('Set-Cookie')
      expect(cookie).toContain(COOKIE_NAME)
    })

    it('redirects to root when returnTo is not specified', async () => {
      const mockUser: GitHubUser = {
        login: 'testuser',
        name: 'Test User',
        avatar_url: 'https://example.com/avatar.png',
      }

      const mockFetch3 = mock(async (url: string | URL) => {
        if (
          url.toString() === 'https://github.com/login/oauth/access_token' ||
          (typeof url === 'object' &&
            url.href === 'https://github.com/login/oauth/access_token')
        ) {
          return new Response(
            JSON.stringify({ access_token: 'gho_test_token' }),
            {
              status: 200,
            },
          )
        }
        if (
          url.toString() === 'https://api.github.com/user' ||
          (typeof url === 'object' &&
            url.href === 'https://api.github.com/user')
        ) {
          return new Response(JSON.stringify(mockUser), { status: 200 })
        }
        return new Response('', { status: 404 })
      })
      // biome-ignore lint/suspicious/noExplicitAny: Mock type doesn't match global.fetch signature
      global.fetch = mockFetch3 as any

      const state = encodeURIComponent(JSON.stringify({}))
      const res = await app.request(
        `/auth/callback?code=test_code&state=${state}`,
      )

      expect(res.status).toBe(302)
      expect(res.headers.get('Location')).toBe('/')
    })
  })

  describe('POST /auth/signout', () => {
    it('clears session cookie and redirects to home', async () => {
      const res = await app.request('/auth/signout', {
        method: 'POST',
      })

      expect(res.status).toBe(302)
      expect(res.headers.get('Location')).toBe('/')

      const cookie = res.headers.get('Set-Cookie')
      expect(cookie).toContain(COOKIE_NAME)
      expect(cookie).toContain('Max-Age=0')
    })
  })

  describe('GET /auth/request-access', () => {
    it('shows an unapproved requester who they are signed in as', async () => {
      const cookie = await encryptSession(
        { login: 'outsider', name: 'Out Sider', avatarUrl: '' },
        process.env.SESSION_SECRET as string,
      )
      const res = await app.request('/auth/request-access', {
        headers: { Cookie: `${COOKIE_NAME}=${cookie}` },
      })
      expect(res.status).toBe(200)
      expect(await res.text()).toContain('@outsider')
    })
  })

  describe('POST /auth/request-access', () => {
    async function postRequestAccess(): Promise<Record<string, unknown>> {
      let notified: Record<string, unknown> | undefined
      global.fetch = mock(async (_url: string | URL, init?: RequestInit) => {
        notified = JSON.parse(String(init?.body))
        return new Response('{}', { status: 200 })
      }) as unknown as typeof fetch

      const cookie = await encryptSession(
        { login: 'outsider', name: 'Out Sider', avatarUrl: '' },
        process.env.SESSION_SECRET as string,
      )
      const res = await app.request('/auth/request-access', {
        method: 'POST',
        headers: {
          Cookie: `${COOKIE_NAME}=${cookie}`,
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'forms.example.test',
        },
      })
      expect(res.status).toBe(302)
      expect(mockAccessStore.requestAccess).toHaveBeenCalledWith('outsider')
      if (!notified) throw new Error('no notification sent')
      return notified
    }

    it('links to the admin page of the branch the request came from', async () => {
      process.env.BASE_PATH = '/story-7-thing'
      const event = await postRequestAccess()
      expect(event.url).toBe(
        'https://forms.example.test/story-7-thing/admin/users',
      )
      expect(String(event.title)).toContain('story-7-thing')
      expect(String(event.details)).toContain('story-7-thing')
    })

    it('links to the root admin page when there is no base path', async () => {
      delete process.env.BASE_PATH
      const event = await postRequestAccess()
      expect(event.url).toBe('https://forms.example.test/admin/users')
    })
  })
})
