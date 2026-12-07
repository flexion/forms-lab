import { Database } from 'bun:sqlite'

export type AccessStatus = 'approved' | 'pending' | 'revoked'
export type AccessSource = 'domain' | 'env' | 'admin' | 'request'

export interface AccessEntry {
  login: string
  status: AccessStatus
  source: AccessSource
  requestedAt: number | null
  decidedAt: number | null
  decidedBy: string | null
  /** Most recent authenticated request (unix seconds), throttled. */
  lastSeenAt: number | null
  /** Free-text note the requester left with their request. */
  note: string | null
  /** When the approval email was sent (epoch seconds), if it was. */
  approvalEmailSentAt: number | null
  /** Why the approval email was not sent, if it wasn't. */
  approvalEmailError: string | null
}

/**
 * Minimum gap between `last_seen_at` writes for one user. "Last seen" is
 * for answering "did they come back?", not for tracking individual visits.
 */
export const LAST_SEEN_THROTTLE_SECONDS = 15 * 60

export interface AccessStore {
  get(login: string): AccessEntry | null
  requestAccess(login: string, note?: string | null): void
  /** Replace the note of a pending request; approved and revoked rows are untouched. */
  updateNote(login: string, note: string | null): void
  approve(login: string, decidedBy: string): void
  deny(login: string, decidedBy: string): void
  revoke(login: string, decidedBy: string): void
  setApproved(login: string, source: AccessSource): void
  /**
   * Record that an existing user made an authenticated request at `now`.
   * Writes only when the stored value is older than
   * LAST_SEEN_THROTTLE_SECONDS; never creates a row.
   */
  recordSeen(login: string, now?: number): void
  listByStatus(status: AccessStatus): AccessEntry[]
  /** Record the outcome of the approval email; sets one field, clears the other. */
  recordApprovalEmail(
    login: string,
    result: { sentAt: number } | { error: string },
  ): void
}

const COLUMNS =
  'login, status, source, requested_at, decided_at, decided_by, last_seen_at, note, approval_email_sent_at, approval_email_error'

/** Columns added after the original table; all nullable. */
const ADDED_COLUMNS: ReadonlyArray<[name: string, type: string]> = [
  ['last_seen_at', 'INTEGER'],
  ['note', 'TEXT'],
  ['approval_email_sent_at', 'INTEGER'],
  ['approval_email_error', 'TEXT'],
]

export function createAccessStore(dbPath: string): AccessStore {
  const db = new Database(dbPath)
  db.run('PRAGMA journal_mode = WAL')
  db.run(`
    CREATE TABLE IF NOT EXISTS user_access (
      login TEXT PRIMARY KEY,
      status TEXT NOT NULL CHECK (status IN ('approved', 'pending', 'revoked')),
      source TEXT NOT NULL CHECK (source IN ('domain', 'env', 'admin', 'request')),
      requested_at INTEGER,
      decided_at INTEGER,
      decided_by TEXT
    )
  `)
  const existing = new Set(
    (
      db.query('PRAGMA table_info(user_access)').all() as Array<{
        name: string
      }>
    ).map((c) => c.name),
  )
  for (const [name, type] of ADDED_COLUMNS) {
    if (!existing.has(name)) {
      db.run(`ALTER TABLE user_access ADD COLUMN ${name} ${type}`)
    }
  }

  function rowToEntry(row: Record<string, unknown>): AccessEntry {
    return {
      login: row.login as string,
      status: row.status as AccessStatus,
      source: row.source as AccessSource,
      requestedAt: (row.requested_at as number) ?? null,
      decidedAt: (row.decided_at as number) ?? null,
      decidedBy: (row.decided_by as string) ?? null,
      lastSeenAt: (row.last_seen_at as number) ?? null,
      note: (row.note as string) ?? null,
      approvalEmailSentAt: (row.approval_email_sent_at as number) ?? null,
      approvalEmailError: (row.approval_email_error as string) ?? null,
    }
  }

  return {
    get(login: string): AccessEntry | null {
      const row = db
        .query(`SELECT ${COLUMNS} FROM user_access WHERE login = ?`)
        .get(login) as Record<string, unknown> | null
      if (!row) return null
      return rowToEntry(row)
    },

    requestAccess(login: string, note?: string | null): void {
      const now = Math.floor(Date.now() / 1000)
      db.run(
        `INSERT INTO user_access (login, status, source, requested_at, note)
         VALUES (?, 'pending', 'request', ?, ?)
         ON CONFLICT(login) DO NOTHING`,
        [login, now, note ?? null],
      )
    },

    updateNote(login: string, note: string | null): void {
      db.run(
        `UPDATE user_access SET note = ? WHERE login = ? AND status = 'pending'`,
        [note, login],
      )
    },

    recordApprovalEmail(
      login: string,
      result: { sentAt: number } | { error: string },
    ): void {
      const sentAt = 'sentAt' in result ? result.sentAt : null
      const error = 'error' in result ? result.error : null
      db.run(
        `UPDATE user_access
         SET approval_email_sent_at = ?, approval_email_error = ?
         WHERE login = ?`,
        [sentAt, error, login],
      )
    },

    approve(login: string, decidedBy: string): void {
      const now = Math.floor(Date.now() / 1000)
      db.run(
        `UPDATE user_access SET status = 'approved', decided_at = ?, decided_by = ?
         WHERE login = ? AND status != 'approved'`,
        [now, decidedBy, login],
      )
    },

    deny(login: string, decidedBy: string): void {
      const now = Math.floor(Date.now() / 1000)
      db.run(
        `UPDATE user_access SET status = 'revoked', decided_at = ?, decided_by = ?, last_seen_at = NULL WHERE login = ?`,
        [now, decidedBy, login],
      )
    },

    revoke(login: string, decidedBy: string): void {
      const now = Math.floor(Date.now() / 1000)
      db.run(
        `UPDATE user_access SET status = 'revoked', decided_at = ?, decided_by = ?, last_seen_at = NULL WHERE login = ?`,
        [now, decidedBy, login],
      )
    },

    setApproved(login: string, source: AccessSource): void {
      const now = Math.floor(Date.now() / 1000)
      db.run(
        `INSERT INTO user_access (login, status, source, decided_at)
         VALUES (?, 'approved', ?, ?)
         ON CONFLICT(login) DO UPDATE SET
           status = 'approved',
           source = CASE WHEN user_access.status = 'approved' THEN user_access.source ELSE excluded.source END,
           decided_at = CASE WHEN user_access.status = 'approved' THEN user_access.decided_at ELSE excluded.decided_at END`,
        [login, source, now],
      )
    },

    recordSeen(login: string, now = Math.floor(Date.now() / 1000)): void {
      db.run(
        `UPDATE user_access SET last_seen_at = ?
         WHERE login = ? AND (last_seen_at IS NULL OR last_seen_at <= ?)`,
        [now, login, now - LAST_SEEN_THROTTLE_SECONDS],
      )
    },

    listByStatus(status: AccessStatus): AccessEntry[] {
      const rows = db
        .query(
          `SELECT ${COLUMNS} FROM user_access WHERE status = ? ORDER BY requested_at DESC, decided_at DESC`,
        )
        .all(status) as Record<string, unknown>[]
      return rows.map(rowToEntry)
    },
  }
}
