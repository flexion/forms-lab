import { afterEach, describe, expect, it } from 'bun:test'
import { unlinkSync } from 'node:fs'
import {
  createAccessStore,
  LAST_SEEN_THROTTLE_SECONDS,
} from '../src/services/auth'

const TEST_DB = '/tmp/test-access-store.sqlite'

function cleanup() {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`)
    } catch {
      /* ignore */
    }
  }
}

describe('AccessStore', () => {
  afterEach(cleanup)

  it('returns null for unknown user', () => {
    const store = createAccessStore(TEST_DB)
    expect(store.get('unknown')).toBeNull()
  })

  it('sets a user to pending via requestAccess', () => {
    const store = createAccessStore(TEST_DB)
    store.requestAccess('octocat')
    const entry = store.get('octocat')
    expect(entry).not.toBeNull()
    expect(entry?.status).toBe('pending')
    expect(entry?.source).toBe('request')
    expect(entry?.requestedAt).toBeGreaterThan(0)
    expect(entry?.decidedAt).toBeNull()
    expect(entry?.decidedBy).toBeNull()
  })

  it('approves a pending user', () => {
    const store = createAccessStore(TEST_DB)
    store.requestAccess('octocat')
    store.approve('octocat', 'admin1')
    const entry = store.get('octocat')
    expect(entry?.status).toBe('approved')
    expect(entry?.source).toBe('request')
    expect(entry?.decidedBy).toBe('admin1')
    expect(entry?.decidedAt).toBeGreaterThan(0)
  })

  it('revokes an approved user', () => {
    const store = createAccessStore(TEST_DB)
    store.setApproved('octocat', 'admin')
    store.revoke('octocat', 'admin1')
    const entry = store.get('octocat')
    expect(entry?.status).toBe('revoked')
    expect(entry?.decidedBy).toBe('admin1')
  })

  it('denies a pending user', () => {
    const store = createAccessStore(TEST_DB)
    store.requestAccess('octocat')
    store.deny('octocat', 'admin1')
    const entry = store.get('octocat')
    expect(entry?.status).toBe('revoked')
    expect(entry?.decidedBy).toBe('admin1')
  })

  it('sets a user as approved with a given source', () => {
    const store = createAccessStore(TEST_DB)
    store.setApproved('octocat', 'domain')
    const entry = store.get('octocat')
    expect(entry?.status).toBe('approved')
    expect(entry?.source).toBe('domain')
  })

  it('does not downgrade an approved user on setApproved with same source', () => {
    const store = createAccessStore(TEST_DB)
    store.setApproved('octocat', 'admin')
    store.setApproved('octocat', 'domain')
    const entry = store.get('octocat')
    expect(entry?.status).toBe('approved')
    expect(entry?.source).toBe('admin')
  })

  it('lists users by status', () => {
    const store = createAccessStore(TEST_DB)
    store.requestAccess('pending1')
    store.requestAccess('pending2')
    store.setApproved('approved1', 'domain')
    store.setApproved('approved2', 'admin')

    const pending = store.listByStatus('pending')
    expect(pending).toHaveLength(2)

    const approved = store.listByStatus('approved')
    expect(approved).toHaveLength(2)
  })

  it('requestAccess is idempotent for pending users', () => {
    const store = createAccessStore(TEST_DB)
    store.requestAccess('octocat')
    const first = store.get('octocat')
    store.requestAccess('octocat')
    const second = store.get('octocat')
    expect(second?.requestedAt).toBe(first?.requestedAt)
  })

  describe('last seen', () => {
    it('starts with no last-seen time', () => {
      const store = createAccessStore(TEST_DB)
      store.setApproved('octocat', 'admin')
      expect(store.get('octocat')?.lastSeenAt).toBeNull()
    })

    it('records when a user was seen', () => {
      const store = createAccessStore(TEST_DB)
      store.setApproved('octocat', 'admin')
      store.recordSeen('octocat', 1_000_000)
      expect(store.get('octocat')?.lastSeenAt).toBe(1_000_000)
    })

    it('throttles writes within the throttle window', () => {
      const store = createAccessStore(TEST_DB)
      store.setApproved('octocat', 'admin')
      store.recordSeen('octocat', 1_000_000)
      store.recordSeen('octocat', 1_000_000 + LAST_SEEN_THROTTLE_SECONDS - 1)
      expect(store.get('octocat')?.lastSeenAt).toBe(1_000_000)
    })

    it('writes again once the throttle window has passed', () => {
      const store = createAccessStore(TEST_DB)
      store.setApproved('octocat', 'admin')
      store.recordSeen('octocat', 1_000_000)
      store.recordSeen('octocat', 1_000_000 + LAST_SEEN_THROTTLE_SECONDS)
      expect(store.get('octocat')?.lastSeenAt).toBe(
        1_000_000 + LAST_SEEN_THROTTLE_SECONDS,
      )
    })

    it('does not create a row for an unknown login', () => {
      const store = createAccessStore(TEST_DB)
      store.recordSeen('ghost', 1_000_000)
      expect(store.get('ghost')).toBeNull()
    })

    it('adds the column to a database created before it existed', () => {
      const { Database } = require('bun:sqlite')
      const db = new Database(TEST_DB)
      db.run(`
        CREATE TABLE user_access (
          login TEXT PRIMARY KEY,
          status TEXT NOT NULL CHECK (status IN ('approved', 'pending', 'revoked')),
          source TEXT NOT NULL CHECK (source IN ('domain', 'env', 'admin', 'request')),
          requested_at INTEGER,
          decided_at INTEGER,
          decided_by TEXT
        )
      `)
      db.run(
        "INSERT INTO user_access (login, status, source) VALUES ('old', 'approved', 'admin')",
      )
      db.close()

      const store = createAccessStore(TEST_DB)
      expect(store.get('old')?.lastSeenAt).toBeNull()
      store.recordSeen('old', 1_000_000)
      expect(store.get('old')?.lastSeenAt).toBe(1_000_000)
      // Re-opening an already-migrated database is a no-op.
      expect(() => createAccessStore(TEST_DB)).not.toThrow()
    })

    it('clears last seen when access is revoked', () => {
      const store = createAccessStore(TEST_DB)
      store.setApproved('octocat', 'admin')
      store.recordSeen('octocat', 1_000_000)
      store.revoke('octocat', 'admin1')
      expect(store.get('octocat')?.lastSeenAt).toBeNull()
    })

    it('keeps the original approval time when approving twice', () => {
      const store = createAccessStore(TEST_DB)
      store.requestAccess('octocat')
      store.approve('octocat', 'admin1')
      const first = store.get('octocat')
      store.approve('octocat', 'admin2')
      expect(store.get('octocat')?.decidedAt).toBe(first?.decidedAt ?? -1)
      expect(store.get('octocat')?.decidedBy).toBe('admin1')
    })
  })
})
