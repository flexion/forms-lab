import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, it } from 'bun:test'
import { unlinkSync } from 'node:fs'
import {
  contactEmail,
  createUserStore,
  type GitHubEmail,
  type GitHubUser,
} from '../src/services/auth'
import type { UserProfile } from '../src/types/models'

const TEST_DB = '/tmp/test-user-store.sqlite'

function cleanup() {
  try {
    unlinkSync(TEST_DB)
  } catch {
    // ignore if file doesn't exist
  }
  try {
    unlinkSync(`${TEST_DB}-wal`)
  } catch {
    // ignore
  }
  try {
    unlinkSync(`${TEST_DB}-shm`)
  } catch {
    // ignore
  }
}

describe('UserStore', () => {
  afterEach(cleanup)

  it('upserts and retrieves a user', () => {
    const store = createUserStore(TEST_DB)
    store.upsert({
      login: 'octocat',
      name: 'Octo Cat',
      avatarUrl: 'https://example.com/octocat.png',
    })

    const user = store.get('octocat')
    expect(user).not.toBeNull()
    expect(user?.login).toBe('octocat')
    expect(user?.name).toBe('Octo Cat')
    expect(user?.avatarUrl).toBe('https://example.com/octocat.png')
    expect(typeof user?.createdAt).toBe('number')
    expect(typeof user?.updatedAt).toBe('number')
  })

  it('updates existing user on upsert', () => {
    const store = createUserStore(TEST_DB)
    store.upsert({
      login: 'octocat',
      name: 'Octo Cat',
      avatarUrl: 'https://example.com/old.png',
    })
    const first = store.get('octocat')

    store.upsert({
      login: 'octocat',
      name: 'Octo Cat Updated',
      avatarUrl: 'https://example.com/new.png',
    })
    const second = store.get('octocat')

    expect(second).not.toBeNull()
    expect(second?.name).toBe('Octo Cat Updated')
    expect(second?.avatarUrl).toBe('https://example.com/new.png')
    expect(second?.createdAt).toBe(first?.createdAt)
    expect(second?.updatedAt).toBeGreaterThanOrEqual(first?.updatedAt ?? 0)
  })

  it('returns null for unknown user', () => {
    const store = createUserStore(TEST_DB)
    expect(store.get('nonexistent')).toBeNull()
  })

  it('checks if user exists', () => {
    const store = createUserStore(TEST_DB)
    expect(store.exists('octocat')).toBe(false)

    store.upsert({
      login: 'octocat',
      name: 'Octo Cat',
      avatarUrl: 'https://example.com/octocat.png',
    })
    expect(store.exists('octocat')).toBe(true)
  })

  it('migrates an old-schema users table without losing rows', () => {
    const old = new Database(TEST_DB)
    old.run(`
      CREATE TABLE users (
        login TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        avatar_url TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
    old.run(
      "INSERT INTO users VALUES ('legacy', 'Legacy User', 'https://x/a.png', 1, 1)",
    )
    old.close()

    const store = createUserStore(TEST_DB)
    // Opening twice must be idempotent
    createUserStore(TEST_DB)

    const legacy = store.get('legacy')
    expect(legacy?.name).toBe('Legacy User')
    expect(legacy?.company).toBeNull()
    expect(legacy?.githubId).toBeNull()
    expect(legacy?.emails).toEqual([])

    store.saveGitHubProfile(
      { login: 'legacy', name: 'Legacy', avatar_url: 'a', company: 'Acme' },
      [],
    )
    expect(store.get('legacy')?.company).toBe('Acme')
  })

  it('saves and returns the allowlisted GitHub profile and emails', () => {
    const store = createUserStore(TEST_DB)
    const ghUser: GitHubUser = {
      login: 'octocat',
      name: 'Octo Cat',
      avatar_url: 'https://example.com/o.png',
      id: 583231,
      company: '@github',
      location: 'San Francisco',
      blog: 'https://github.blog',
      bio: 'A cat',
      email: 'octocat@github.com',
      twitter_username: 'octo',
      html_url: 'https://github.com/octocat',
      created_at: '2011-01-25T18:44:36Z',
    }
    const emails: GitHubEmail[] = [
      {
        email: 'octo@example.com',
        primary: true,
        verified: true,
        visibility: 'private',
      },
      {
        email: 'other@example.com',
        primary: false,
        verified: false,
        visibility: null,
      },
    ]
    store.saveGitHubProfile(ghUser, emails)

    const profile = store.get('octocat')
    expect(profile).toMatchObject({
      login: 'octocat',
      name: 'Octo Cat',
      avatarUrl: 'https://example.com/o.png',
      githubId: 583231,
      company: '@github',
      location: 'San Francisco',
      blog: 'https://github.blog',
      bio: 'A cat',
      publicEmail: 'octocat@github.com',
      twitterUsername: 'octo',
      htmlUrl: 'https://github.com/octocat',
      githubCreatedAt: '2011-01-25T18:44:36Z',
    })
    expect(profile?.emails).toEqual([
      {
        email: 'octo@example.com',
        primary: true,
        verified: true,
        visibility: 'private',
      },
      {
        email: 'other@example.com',
        primary: false,
        verified: false,
        visibility: null,
      },
    ])
  })

  it('falls back to login when GitHub name is null', () => {
    const store = createUserStore(TEST_DB)
    store.saveGitHubProfile({ login: 'noname', name: null, avatar_url: '' }, [])
    const profile = store.get('noname')
    expect(profile?.name).toBe('noname')
    expect(profile?.company).toBeNull()
    expect(profile?.publicEmail).toBeNull()
  })

  it('replaces emails wholesale on each save and keeps createdAt', () => {
    const store = createUserStore(TEST_DB)
    const ghUser: GitHubUser = { login: 'octocat', name: 'O', avatar_url: '' }
    store.saveGitHubProfile(ghUser, [
      {
        email: 'old@example.com',
        primary: true,
        verified: true,
        visibility: null,
      },
      {
        email: 'gone@example.com',
        primary: false,
        verified: true,
        visibility: null,
      },
    ])
    const first = store.get('octocat')
    store.saveGitHubProfile({ ...ghUser, company: 'New Co' }, [
      {
        email: 'new@example.com',
        primary: true,
        verified: true,
        visibility: 'public',
      },
    ])
    const second = store.get('octocat')
    expect(second?.emails.map((e) => e.email)).toEqual(['new@example.com'])
    expect(second?.company).toBe('New Co')
    expect(second?.createdAt).toBe(first?.createdAt ?? -1)
  })

  it('does not touch other users emails', () => {
    const store = createUserStore(TEST_DB)
    store.saveGitHubProfile({ login: 'a', name: 'A', avatar_url: '' }, [
      {
        email: 'a@example.com',
        primary: true,
        verified: true,
        visibility: null,
      },
    ])
    store.saveGitHubProfile({ login: 'b', name: 'B', avatar_url: '' }, [])
    expect(store.get('a')?.emails).toHaveLength(1)
  })

  it('upsert keeps saved profile details', () => {
    const store = createUserStore(TEST_DB)
    store.saveGitHubProfile(
      { login: 'octocat', name: 'O', avatar_url: '', company: 'Acme' },
      [
        {
          email: 'o@example.com',
          primary: true,
          verified: true,
          visibility: null,
        },
      ],
    )
    store.upsert({ login: 'octocat', name: 'O2', avatarUrl: 'x' })
    const profile = store.get('octocat')
    expect(profile?.name).toBe('O2')
    expect(profile?.company).toBe('Acme')
    expect(profile?.emails).toHaveLength(1)
  })
})

describe('contactEmail', () => {
  function profileWith(emails: UserProfile['emails']): UserProfile {
    return {
      login: 'x',
      name: 'X',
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
      emails,
    }
  }

  it('prefers the primary verified email', () => {
    expect(
      contactEmail(
        profileWith([
          {
            email: 'first@x.com',
            primary: false,
            verified: true,
            visibility: null,
          },
          {
            email: 'primary@x.com',
            primary: true,
            verified: true,
            visibility: null,
          },
        ]),
      ),
    ).toBe('primary@x.com')
  })

  it('falls back to the first verified email when primary is unverified', () => {
    expect(
      contactEmail(
        profileWith([
          {
            email: 'primary@x.com',
            primary: true,
            verified: false,
            visibility: null,
          },
          {
            email: 'unverified@x.com',
            primary: false,
            verified: false,
            visibility: null,
          },
          {
            email: 'verified@x.com',
            primary: false,
            verified: true,
            visibility: null,
          },
        ]),
      ),
    ).toBe('verified@x.com')
  })

  it('returns null when no email is verified', () => {
    expect(
      contactEmail(
        profileWith([
          {
            email: 'a@x.com',
            primary: true,
            verified: false,
            visibility: null,
          },
        ]),
      ),
    ).toBeNull()
    expect(contactEmail(profileWith([]))).toBeNull()
  })

  it('ignores the public profile email (not verified by our signal)', () => {
    const p = profileWith([])
    p.publicEmail = 'public@x.com'
    expect(contactEmail(p)).toBeNull()
  })
})
