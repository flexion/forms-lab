import { Database } from 'bun:sqlite'
import type { UserEmail, UserProfile } from '../../types/models'
import type { GitHubEmail, GitHubUser } from './github-oauth'

export interface UserStore {
  upsert(user: { login: string; name: string; avatarUrl: string }): void
  /**
   * Save the allowlisted GitHub profile fields and replace this login's
   * email addresses with `emails`. Called at every sign-in.
   */
  saveGitHubProfile(ghUser: GitHubUser, emails: GitHubEmail[]): void
  get(login: string): UserProfile | null
  exists(login: string): boolean
}

/** Profile columns added after the original table; all nullable. */
const PROFILE_COLUMNS: ReadonlyArray<[name: string, type: string]> = [
  ['github_id', 'INTEGER'],
  ['company', 'TEXT'],
  ['location', 'TEXT'],
  ['blog', 'TEXT'],
  ['bio', 'TEXT'],
  ['public_email', 'TEXT'],
  ['twitter_username', 'TEXT'],
  ['html_url', 'TEXT'],
  ['github_created_at', 'TEXT'],
]

function addMissingColumns(
  db: Database,
  table: string,
  columns: ReadonlyArray<[name: string, type: string]>,
): void {
  const existing = new Set(
    (
      db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
    ).map((c) => c.name),
  )
  for (const [name, type] of columns) {
    if (!existing.has(name)) {
      db.run(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`)
    }
  }
}

/** Primary verified email, else first verified, else null. */
export function contactEmail(profile: UserProfile): string | null {
  const verified = profile.emails.filter((e) => e.verified)
  return (verified.find((e) => e.primary) ?? verified[0])?.email ?? null
}

interface UserRow {
  login: string
  name: string
  avatar_url: string
  created_at: number
  updated_at: number
  github_id: number | null
  company: string | null
  location: string | null
  blog: string | null
  bio: string | null
  public_email: string | null
  twitter_username: string | null
  html_url: string | null
  github_created_at: string | number | null
}

interface EmailRow {
  email: string
  is_primary: number
  verified: number
  visibility: string | null
}

export function createUserStore(dbPath: string): UserStore {
  const db = new Database(dbPath)
  db.run('PRAGMA journal_mode = WAL')
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      login TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      avatar_url TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `)
  addMissingColumns(db, 'users', PROFILE_COLUMNS)
  db.run(`
    CREATE TABLE IF NOT EXISTS user_emails (
      login TEXT NOT NULL,
      email TEXT NOT NULL,
      is_primary INTEGER NOT NULL,
      verified INTEGER NOT NULL,
      visibility TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (login, email)
    )
  `)

  const saveProfile = db.transaction(
    (ghUser: GitHubUser, emails: GitHubEmail[]) => {
      const now = Math.floor(Date.now() / 1000)
      db.run(
        `INSERT INTO users (
           login, name, avatar_url, created_at, updated_at,
           github_id, company, location, blog, bio, public_email,
           twitter_username, html_url, github_created_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(login) DO UPDATE SET
           name = excluded.name,
           avatar_url = excluded.avatar_url,
           updated_at = excluded.updated_at,
           github_id = excluded.github_id,
           company = excluded.company,
           location = excluded.location,
           blog = excluded.blog,
           bio = excluded.bio,
           public_email = excluded.public_email,
           twitter_username = excluded.twitter_username,
           html_url = excluded.html_url,
           github_created_at = excluded.github_created_at`,
        [
          ghUser.login,
          ghUser.name || ghUser.login,
          ghUser.avatar_url ?? '',
          now,
          now,
          ghUser.id ?? null,
          ghUser.company ?? null,
          ghUser.location ?? null,
          ghUser.blog ?? null,
          ghUser.bio ?? null,
          ghUser.email ?? null,
          ghUser.twitter_username ?? null,
          ghUser.html_url ?? null,
          ghUser.created_at ?? null,
        ],
      )
      db.run('DELETE FROM user_emails WHERE login = ?', [ghUser.login])
      for (const e of emails) {
        db.run(
          `INSERT OR REPLACE INTO user_emails
             (login, email, is_primary, verified, visibility, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            ghUser.login,
            e.email,
            e.primary ? 1 : 0,
            e.verified ? 1 : 0,
            e.visibility ?? null,
            now,
          ],
        )
      }
    },
  )

  return {
    upsert(user: { login: string; name: string; avatarUrl: string }): void {
      const now = Math.floor(Date.now() / 1000)
      db.run(
        `INSERT INTO users (login, name, avatar_url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(login) DO UPDATE SET
           name = excluded.name,
           avatar_url = excluded.avatar_url,
           updated_at = excluded.updated_at`,
        [user.login, user.name, user.avatarUrl, now, now],
      )
    },

    saveGitHubProfile(ghUser: GitHubUser, emails: GitHubEmail[]): void {
      saveProfile(ghUser, emails)
    },

    get(login: string): UserProfile | null {
      const row = db
        .query(
          `SELECT login, name, avatar_url, created_at, updated_at,
                  github_id, company, location, blog, bio, public_email,
                  twitter_username, html_url, github_created_at
           FROM users WHERE login = ?`,
        )
        .get(login) as UserRow | null
      if (!row) return null
      const emailRows = db
        .query(
          `SELECT email, is_primary, verified, visibility
           FROM user_emails WHERE login = ?
           ORDER BY rowid ASC`,
        )
        .all(login) as EmailRow[]
      const emails: UserEmail[] = emailRows.map((e) => ({
        email: e.email,
        primary: e.is_primary === 1,
        verified: e.verified === 1,
        visibility: e.visibility,
      }))
      return {
        login: row.login,
        name: row.name,
        avatarUrl: row.avatar_url,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        githubId: row.github_id,
        company: row.company,
        location: row.location,
        blog: row.blog,
        bio: row.bio,
        publicEmail: row.public_email,
        twitterUsername: row.twitter_username,
        htmlUrl: row.html_url,
        githubCreatedAt: row.github_created_at,
        emails,
      }
    },

    exists(login: string): boolean {
      const row = db.query('SELECT 1 FROM users WHERE login = ?').get(login)
      return row !== null
    },
  }
}
