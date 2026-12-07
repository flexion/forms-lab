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
  (`users.updated_at`), Last active (latest of last seen, last sign-in and
  the user's newest activity-log event), Projects (count of
  `projects.created_by`), AI usage (`llm_call` events + estimated cost from
  the activity store's `summarize`). Wrapped in the scrollable table
  container for narrow screens.
- **"Approved, not yet returned" badge**: computed in the route (P4) by a
  pure `engagementOf()` helper: approved with `decidedAt`, and no signal at
  or after `decidedAt`. Sign-ins and activity events count as well as last
  seen, so users who returned on an old cookie before `last_seen_at` existed
  (and created projects or ran AI calls) aren't flagged.
- `approve()` is a no-op for already-approved users, so a stale admin tab
  can't move `decided_at` and re-raise the badge. `last_seen_at` is cleared
  on revoke/deny.

## Review

Two parallel reviews (correctness; security/privacy/UX) on the first commit.
Fixed: AI-call count included non-LLM events; badge ignored activity-log
evidence of a return; re-approve moved `decided_at`; table overflow; mixed
date formats; `last_seen_at` retained after revoke; weak test assertions; no
end-to-end test of the cookie-return path. Threat model updated.
Not changed: admin page reads the whole activity log per load and lists
projects per user. Fine at current scale; move to SQL aggregates if it grows.

## Non-goals

- No page-view / clickstream logging. Timestamps and aggregates only.
  (The activity log already records `sign_in`, `project_created`,
  `pdf_uploaded` and `llm_call` events, kept indefinitely; this story reads
  them but adds no new event types. Retention is noted in the threat model.)
- No cross-deployment rollup: each branch deployment has its own databases.
