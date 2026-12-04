import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { Hono } from 'hono'
import { sessionReader } from '../src/entrypoints/app/middleware/auth'
import { createAuthRoutes } from '../src/entrypoints/app/routes/auth'
import type {
  AccessStore,
  GitHubEmail,
  GitHubUser,
  UserProfile,
  UserStore,
} from '../src/services/auth'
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
      saveGitHubProfile: mock(() => {}),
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
      recordApprovalEmail: mock(() => {}),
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

      // Verify user was persisted (no /user/emails mock → empty list)
      expect(mockUserStore.saveGitHubProfile).toHaveBeenCalledWith(mockUser, [])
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

  describe('GET /auth/callback persists GitHub profile and emails', () => {
    const emails: GitHubEmail[] = [
      {
        email: 'person@flexion.us',
        primary: true,
        verified: true,
        visibility: 'private',
      },
      {
        email: 'person@example.com',
        primary: false,
        verified: false,
        visibility: null,
      },
    ]

    function mockGitHub(user: GitHubUser, userEmails: GitHubEmail[]) {
      const calls: string[] = []
      global.fetch = mock(async (url: string | URL) => {
        const u = url.toString()
        calls.push(u)
        if (u === 'https://github.com/login/oauth/access_token') {
          return new Response(JSON.stringify({ access_token: 'gho_t' }))
        }
        if (u === 'https://api.github.com/user') {
          return new Response(JSON.stringify(user))
        }
        if (u === 'https://api.github.com/user/emails') {
          return new Response(JSON.stringify(userEmails))
        }
        return new Response('', { status: 404 })
      }) as unknown as typeof fetch
      return calls
    }

    async function signIn() {
      const state = encodeURIComponent(JSON.stringify({ returnTo: '/' }))
      return app.request(`/auth/callback?code=c&state=${state}`)
    }

    const fullUser: GitHubUser = {
      login: 'person',
      name: null,
      avatar_url: 'https://example.com/a.png',
      id: 42,
      company: 'Acme',
      location: 'Here',
      html_url: 'https://github.com/person',
    }

    it('env-allowlisted users: fetches emails and saves them', async () => {
      process.env.ALLOWED_USERS = 'person'
      const calls = mockGitHub(fullUser, emails)
      const res = await signIn()
      expect(res.headers.get('Location')).toBe('/')
      expect(mockAccessStore.setApproved).toHaveBeenCalledWith('person', 'env')
      expect(mockUserStore.saveGitHubProfile).toHaveBeenCalledWith(
        fullUser,
        emails,
      )
      expect(
        calls.filter((u) => u === 'https://api.github.com/user/emails'),
      ).toHaveLength(1)
    })

    it('domain-approved users: reuses the one emails fetch and saves them', async () => {
      process.env.ALLOWED_USERS = 'someoneelse'
      const calls = mockGitHub(fullUser, emails)
      const res = await signIn()
      expect(res.headers.get('Location')).toBe('/')
      expect(mockAccessStore.setApproved).toHaveBeenCalledWith(
        'person',
        'domain',
      )
      expect(mockUserStore.saveGitHubProfile).toHaveBeenCalledWith(
        fullUser,
        emails,
      )
      expect(
        calls.filter((u) => u === 'https://api.github.com/user/emails'),
      ).toHaveLength(1)
    })

    it('new requesters: saves profile and emails before request-access', async () => {
      process.env.ALLOWED_USERS = 'someoneelse'
      const outsideEmails: GitHubEmail[] = [
        {
          email: 'person@example.com',
          primary: true,
          verified: true,
          visibility: null,
        },
      ]
      mockGitHub(fullUser, outsideEmails)
      const res = await signIn()
      expect(res.headers.get('Location')).toBe('/auth/request-access')
      expect(mockAccessStore.setApproved).not.toHaveBeenCalled()
      expect(mockUserStore.saveGitHubProfile).toHaveBeenCalledWith(
        fullUser,
        outsideEmails,
      )
    })

    it('pending requesters: refreshes profile and emails at sign-in', async () => {
      // Requests made before this story have no emails on file; the next
      // sign-in must fill them in so approval can email the requester.
      process.env.ALLOWED_USERS = 'someoneelse'
      const outsideEmails: GitHubEmail[] = [
        {
          email: 'person@example.com',
          primary: true,
          verified: true,
          visibility: null,
        },
      ]
      mockAccessStore.get = mock(() => ({
        login: 'person',
        status: 'pending',
        source: 'request',
        requestedAt: 1,
        decidedAt: null,
        decidedBy: null,
        note: null,
        approvalEmailSentAt: null,
        approvalEmailError: null,
      })) as unknown as AccessStore['get']
      mockGitHub(fullUser, outsideEmails)
      const res = await signIn()
      expect(res.headers.get('Location')).toBe('/auth/access-pending')
      expect(mockAccessStore.setApproved).not.toHaveBeenCalled()
      expect(mockUserStore.saveGitHubProfile).toHaveBeenCalledWith(
        fullUser,
        outsideEmails,
      )
    })

    it('saves with empty emails when the emails fetch fails', async () => {
      process.env.ALLOWED_USERS = 'person'
      mockGitHub(fullUser, emails)
      const base = global.fetch
      global.fetch = mock(async (url: string | URL, init?: RequestInit) => {
        if (url.toString() === 'https://api.github.com/user/emails') {
          return new Response('', { status: 403 })
        }
        return base(url, init)
      }) as unknown as typeof fetch
      const res = await signIn()
      expect(res.headers.get('Location')).toBe('/')
      expect(mockUserStore.saveGitHubProfile).toHaveBeenCalledWith(fullUser, [])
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

    it('offers an optional, labelled note field', async () => {
      const res = await app.request('/auth/request-access')
      const html = await res.text()
      const textarea = html.match(/<textarea[^>]*>/)?.[0] ?? ''
      expect(textarea).toContain('name="note"')
      expect(textarea).toContain('maxlength="1000"')
      expect(textarea).not.toContain('required')
      const id = textarea.match(/id="([^"]+)"/)?.[1]
      expect(id).toBeTruthy()
      expect(html).toContain(`for="${id}"`)
      expect(html).toContain('Tell us a little about yourself')
      expect(html).toContain('Request Access')
    })
  })

  describe('POST /auth/request-access', () => {
    async function postRequestAccess(
      form?: Record<string, string>,
    ): Promise<Record<string, unknown>> {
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
          ...(form
            ? { 'Content-Type': 'application/x-www-form-urlencoded' }
            : {}),
        },
        body: form ? new URLSearchParams(form).toString() : undefined,
      })
      expect(res.status).toBe(302)
      expect(mockAccessStore.requestAccess).toHaveBeenCalled()
      if (!notified) throw new Error('no notification sent')
      return notified
    }

    function profile(overrides: Partial<UserProfile> = {}): UserProfile {
      return {
        login: 'outsider',
        name: 'Out Sider',
        avatarUrl: '',
        createdAt: 0,
        updatedAt: 0,
        githubId: null,
        company: null,
        location: null,
        blog: null,
        bio: null,
        publicEmail: null,
        twitterUsername: null,
        htmlUrl: null,
        githubCreatedAt: null,
        emails: [],
        ...overrides,
      }
    }

    it('stores a null note when none is submitted', async () => {
      await postRequestAccess()
      expect(mockAccessStore.requestAccess).toHaveBeenCalledWith(
        'outsider',
        null,
      )
    })

    it('stores the trimmed note', async () => {
      await postRequestAccess({ note: '  I work at Acme  ' })
      expect(mockAccessStore.requestAccess).toHaveBeenCalledWith(
        'outsider',
        'I work at Acme',
      )
    })

    it('stores null for a whitespace-only note', async () => {
      await postRequestAccess({ note: '   \n ' })
      expect(mockAccessStore.requestAccess).toHaveBeenCalledWith(
        'outsider',
        null,
      )
    })

    it('caps the note at 1000 characters', async () => {
      await postRequestAccess({ note: 'x'.repeat(1500) })
      const calls = (mockAccessStore.requestAccess as ReturnType<typeof mock>)
        .mock.calls
      expect(String(calls[0]?.[1])).toHaveLength(1000)
    })

    it('includes contact email, company and note in the notification', async () => {
      mockUserStore.get = mock(() =>
        profile({
          company: 'Acme',
          emails: [
            {
              email: 'out@acme.test',
              primary: true,
              verified: true,
              visibility: null,
            },
          ],
        }),
      )
      const event = await postRequestAccess({ note: 'Sent by Pat' })
      const details = String(event.details)
      expect(details).toContain('out@acme.test')
      expect(details).toContain('Acme')
      expect(details).toContain('Sent by Pat')
    })

    it('says there is no verified email when none is on file', async () => {
      mockUserStore.get = mock(() => profile())
      const event = await postRequestAccess()
      const details = String(event.details)
      expect(details).toContain('no verified email')
      expect(details).not.toContain('Company')
      expect(details).not.toContain('Note')
    })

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
