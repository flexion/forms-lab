---
status: working
---
# Story #145 — Admin sees whether approved users come back

## Problem

After approving an external access request there was no way to tell, short of
SQL on the server, whether the person ever returned. Two blind spots:

1. `users.updated_at` (last OAuth sign-in) exists but isn't shown.
2. The request-access flow issues a 7-day session cookie, and once approved,
   that cookie admits the user without a new sign-in, so nothing records
   the visit.

## Design

- **`user_access.last_seen_at`** (nullable INTEGER, added by idempotent
  migration). `AccessStore.recordSeen(login, now)` writes it only when the
  stored value is older than 15 minutes (throttle in the `UPDATE ... WHERE`,
  so concurrent requests can't double-write and most requests skip the write).
- **`sessionReader`** calls `recordSeen` when it resolves an *approved* user
  from an existing access row, guarded in JS by the entry it already loaded, so
  most requests do no write. Pending/revoked/no-row sessions aren't recorded.
- **Admin page** (`/admin/users`), Approved table gains: Last sign-in
  (`users.updated_at`), Last seen, Projects (count of `projects.created_by`),
  AI usage (calls + estimated cost from the activity store's `summarize`).
- **"Approved, not yet returned" badge**: computed in the route (P4) by a
  pure `engagementOf()` helper: approved with `decidedAt`, and neither last
  seen nor last sign-in is at/after `decidedAt`. Using last sign-in as a
  fallback keeps the badge honest for users who returned before
  `last_seen_at` existed.

## Non-goals

- No page-view / clickstream logging. Timestamps and aggregates only.
- No cross-deployment rollup: each branch deployment has its own databases.
