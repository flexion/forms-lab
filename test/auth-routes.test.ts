import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { Hono } from 'hono'
import { sessionReader } from '../src/entrypoints/app/middleware/auth'
import { createAuthRoutes } from '../src/entrypoints/app/routes/auth'
import type {
  AccessEntry,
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
      updateNote: mock(() => {}),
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
        lastSeenAt: null,
        note: null,
        approvalEmailSentAt: null,
        approvalEmailError: null,
      })) as unknown as AccessStore['get']
      mockGitHub(fullUser, outsideEmails)
      const res = await signIn()
      expect(res.headers.get('Location')).toBe('/auth/access-pending')
      // Same temporary session new requesters get, so the status page
      // knows who they are.
      expect(res.headers.get('Set-Cookie')).toContain(`${COOKIE_NAME}=`)
      expect(res.headers.get('Set-Cookie')).not.toContain('Max-Age=0')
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

  describe('returning requesters', () => {
    const REQUESTED_AT = Date.UTC(2026, 10, 3, 23, 30) / 1000 // Nov 3, 2026 UTC

    function accessEntry(
      status: AccessEntry['status'],
      overrides: Partial<AccessEntry> = {},
    ): AccessEntry {
      return {
        login: 'outsider',
        status,
        source: 'request',
        requestedAt: REQUESTED_AT,
        decidedAt: null,
        decidedBy: null,
        lastSeenAt: null,
        note: null,
        approvalEmailSentAt: null,
        approvalEmailError: null,
        ...overrides,
      }
    }

    function givenEntry(entry: AccessEntry | null) {
      mockAccessStore.get = mock(() => entry) as unknown as AccessStore['get']
    }

    function givenProfile(overrides: Partial<UserProfile> = {}) {
      mockUserStore.get = mock(() => ({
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
      })) as unknown as UserStore['get']
    }

    async function sessionCookie(): Promise<string> {
      const cookie = await encryptSession(
        { login: 'outsider', name: 'Out Sider', avatarUrl: '' },
        process.env.SESSION_SECRET as string,
      )
      return `${COOKIE_NAME}=${cookie}`
    }

    async function get(path: string, signedIn = true) {
      return app.request(path, {
        headers: signedIn ? { Cookie: await sessionCookie() } : {},
      })
    }

    async function post(form: Record<string, string>) {
      const notified: Record<string, unknown>[] = []
      global.fetch = mock(async (_url: string | URL, init?: RequestInit) => {
        notified.push(JSON.parse(String(init?.body)))
        return new Response('{}', { status: 200 })
      }) as unknown as typeof fetch
      const res = await app.request('/auth/request-access', {
        method: 'POST',
        headers: {
          Cookie: await sessionCookie(),
          'Content-Type': 'application/x-www-form-urlencoded',
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'forms.example.test',
        },
        body: new URLSearchParams(form).toString(),
      })
      return { res, notified }
    }

    describe('GET /auth/request-access', () => {
      it('shows the blank form to signed-in users with no entry', async () => {
        givenEntry(null)
        const res = await get('/auth/request-access')
        expect(res.status).toBe(200)
        expect(await res.text()).toContain('name="note"')
      })

      it('sends pending users to their status page', async () => {
        givenEntry(accessEntry('pending'))
        const res = await get('/auth/request-access')
        expect(res.status).toBe(302)
        expect(res.headers.get('Location')).toBe('/auth/access-pending')
      })

      it('sends approved users home', async () => {
        givenEntry(accessEntry('approved'))
        const res = await get('/auth/request-access')
        expect(res.status).toBe(302)
        expect(res.headers.get('Location')).toBe('/')
      })

      it('treats revoked users as signed out and clears their cookie', async () => {
        givenEntry(accessEntry('revoked'))
        const res = await get('/auth/request-access')
        const html = await res.text()
        expect(html).not.toContain('@outsider')
        expect(res.headers.get('Set-Cookie')).toContain('Max-Age=0')
      })
    })

    describe('GET /auth/access-pending', () => {
      it('shows the submitted date and where we will email them', async () => {
        givenEntry(accessEntry('pending'))
        givenProfile({
          emails: [
            {
              email: 'out@acme.test',
              primary: true,
              verified: true,
              visibility: null,
            },
          ],
        })
        const html = await (await get('/auth/access-pending')).text()
        expect(html).toContain('Nov 3, 2026')
        expect(html).toContain('out@acme.test')
        expect(html).not.toContain('verify an email')
      })

      it('hints at adding a verified GitHub email when none is on file', async () => {
        givenEntry(accessEntry('pending'))
        givenProfile()
        const html = await (await get('/auth/access-pending')).text()
        expect(html).toContain('verify an email')
        expect(html).toContain('https://github.com/settings/emails')
      })

      it('prefills the escaped note in an update form', async () => {
        givenEntry(accessEntry('pending', { note: 'Hi <b>there</b> & co' }))
        givenProfile()
        const html = await (await get('/auth/access-pending')).text()
        const form =
          html.match(/<form[^>]*action="\/auth\/request-access"[^>]*>/)?.[0] ??
          ''
        expect(form).toContain('method="post"')
        const textarea = html.match(/<textarea[^>]*>([^<]*)<\/textarea>/)
        expect(textarea?.[0]).toContain('name="note"')
        expect(textarea?.[1]).toBe('Hi &lt;b&gt;there&lt;/b&gt; &amp; co')
        expect(html).not.toContain('<b>there</b>')
        expect(html).toContain('Tell us a little about yourself')
        expect(html).toContain('Update my request')
        expect(html).not.toContain('role="status"')
      })

      it('confirms an update', async () => {
        givenEntry(accessEntry('pending'))
        givenProfile()
        const html = await (await get('/auth/access-pending?updated=1')).text()
        expect(html).toContain('role="status"')
        expect(html).toContain('Your request has been updated')
      })

      it('confirms an update on the generic page after sign-out of the temporary session', async () => {
        const html = await (
          await get('/auth/access-pending?updated=1', false)
        ).text()
        expect(html).toContain('Your request has been updated')
        expect(html).not.toContain('<textarea')
      })

      it('shows the generic page without a session', async () => {
        givenEntry(accessEntry('pending', { note: 'secret note' }))
        const html = await (await get('/auth/access-pending', false)).text()
        expect(html).toContain('Access Request Pending')
        expect(html).not.toContain('<textarea')
        expect(html).not.toContain('secret note')
        expect(html).not.toContain('role="status"')
      })

      it('shows the generic page to non-pending users', async () => {
        for (const status of ['approved', 'revoked'] as const) {
          givenEntry(accessEntry(status, { note: 'secret note' }))
          const html = await (await get('/auth/access-pending')).text()
          expect(html).toContain('Access Request Pending')
          expect(html).not.toContain('<textarea')
          expect(html).not.toContain('secret note')
        }
      })
    })

    describe('POST /auth/request-access', () => {
      it('creates a request and notifies when there is no entry', async () => {
        givenEntry(null)
        const { res, notified } = await post({ note: 'hello' })
        expect(res.headers.get('Location')).toBe('/auth/access-pending')
        expect(mockAccessStore.requestAccess).toHaveBeenCalledWith(
          'outsider',
          'hello',
        )
        expect(mockAccessStore.updateNote).not.toHaveBeenCalled()
        expect(notified.map((e) => e.type)).toEqual(['access.requested'])
      })

      it('updates a changed note and sends access.request-updated', async () => {
        process.env.BASE_PATH = '/story-7-thing'
        givenEntry(accessEntry('pending', { note: 'old' }))
        givenProfile({
          company: 'Acme',
          emails: [
            {
              email: 'out@acme.test',
              primary: true,
              verified: true,
              visibility: null,
            },
          ],
        })
        const { res, notified } = await post({ note: '  new note  ' })
        expect(res.status).toBe(302)
        expect(res.headers.get('Location')).toBe(
          '/story-7-thing/auth/access-pending?updated=1',
        )
        expect(mockAccessStore.updateNote).toHaveBeenCalledWith(
          'outsider',
          'new note',
        )
        expect(mockAccessStore.requestAccess).not.toHaveBeenCalled()
        expect(notified).toHaveLength(1)
        const event = notified[0] as Record<string, unknown>
        expect(event.type).toBe('access.request-updated')
        expect(event.status).toBe('info')
        expect(String(event.title)).toContain('@outsider')
        expect(String(event.title)).toContain('story-7-thing')
        expect(event.url).toBe(
          'https://forms.example.test/story-7-thing/admin/users',
        )
        const details = String(event.details)
        expect(details).toContain('outsider')
        expect(details).toContain('story-7-thing')
        expect(details).toContain('out@acme.test')
        expect(details).toContain('Company: Acme')
        expect(details).toContain('Note: new note')
      })

      it('clears the note when emptied, and says so', async () => {
        givenEntry(accessEntry('pending', { note: 'old' }))
        givenProfile()
        const { notified } = await post({ note: '   ' })
        expect(mockAccessStore.updateNote).toHaveBeenCalledWith(
          'outsider',
          null,
        )
        expect(notified).toHaveLength(1)
        expect(String(notified[0]?.details)).toContain('no verified email')
        expect(String(notified[0]?.details)).toContain('Note: (removed)')
      })

      it('does nothing but redirect when the normalized note is unchanged', async () => {
        givenEntry(accessEntry('pending', { note: 'same' }))
        const { res, notified } = await post({ note: ' same \n' })
        expect(res.headers.get('Location')).toBe(
          '/auth/access-pending?updated=1',
        )
        expect(mockAccessStore.updateNote).not.toHaveBeenCalled()
        expect(mockAccessStore.requestAccess).not.toHaveBeenCalled()
        expect(notified).toHaveLength(0)
      })

      it('compares against the capped note', async () => {
        givenEntry(accessEntry('pending', { note: 'x'.repeat(1000) }))
        const { notified } = await post({ note: 'x'.repeat(1500) })
        expect(mockAccessStore.updateNote).not.toHaveBeenCalled()
        expect(notified).toHaveLength(0)
      })

      it('changes nothing for approved users and sends them home', async () => {
        givenEntry(accessEntry('approved'))
        const { res, notified } = await post({ note: 'again' })
        expect(res.headers.get('Location')).toBe('/')
        expect(mockAccessStore.updateNote).not.toHaveBeenCalled()
        expect(mockAccessStore.requestAccess).not.toHaveBeenCalled()
        expect(notified).toHaveLength(0)
      })

      it('keeps the session so a pending requester can return to their status', async () => {
        givenEntry(accessEntry('pending'))
        const { res } = await post({ note: 'changed' })
        expect(res.headers.get('Set-Cookie') ?? '').not.toContain('Max-Age=0')
      })

      it('changes nothing for revoked users', async () => {
        givenEntry(accessEntry('revoked'))
        const { res, notified } = await post({ note: 'again' })
        // Signed out by the session reader; signing in again leads to
        // access-denied via the callback.
        expect(res.headers.get('Location')).toBe('/auth/signin')
        expect(mockAccessStore.updateNote).not.toHaveBeenCalled()
        expect(mockAccessStore.requestAccess).not.toHaveBeenCalled()
        expect(notified).toHaveLength(0)
      })
    })
  })
})
