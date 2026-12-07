# Review — Story #145: Admin sees whether approved users come back

**Date:** 2026-12-07
**Branch:** story-145/admin-user-engagement

## Process

Two independent reviewers ran in parallel against the first commit (1aa56fa):
one for correctness, one for security, privacy and UX. Fixes landed in a
follow-up commit, and the correctness reviewer then re-verified them; it found
no regressions. Full suite: 1476 pass, 0 fail; lint and type check clean.

## AC coverage

| AC | Status | Evidence |
|----|--------|----------|
| Last sign-in and last seen shown | Met | `admin-routes.test.ts` (sign-in time rendered in both columns) |
| Last seen updates on an existing cookie, throttled ~15 min | Met | `auth-middleware.test.ts` (last seen); `access-store.test.ts` (throttle); end-to-end pre-approval-cookie test in `admin-routes.test.ts` |
| Projects created and AI calls/cost shown | Met | `admin-routes.test.ts` (projects + usage; non-LLM events excluded) |
| "Approved, not yet returned" badge | Met | `admin-engagement.test.ts`; `admin-routes.test.ts` (badge appears, then clears) |
| Clear "Never"/"None" for no activity | Met | `admin-routes.test.ts` ("Never" and "None") |
| Migration, no backfill | Met | `access-store.test.ts` (adds the column to a pre-existing table; idempotent) |

## Issues found and resolved

- **Bug:** the "AI usage" count included `sign_in`, `project_created` and
  `pdf_uploaded` events. Now only `llm_call` events count (`summarize` adds a
  `llmCalls` field per user).
- **Bug:** the badge flagged users who returned on an older cookie before
  `last_seen_at` existed, even if they had created projects or made AI calls.
  It now counts the user's newest activity-log event as a signal.
- `approve()` on an already-approved user reset `decided_at`, which brought
  the badge back. It is now a no-op.
- `last_seen_at` was kept after revoke or deny. It is now cleared, which also
  fixes a throttle edge case on re-approval.
- UX: the 7-column table overflowed narrow screens (now `ScrollableTable`).
  The page mixed two date formats (now one UTC format). The badge now has a
  tooltip giving the approval time. The column is renamed "Last active" to
  match what it shows.
- The threat model was missing an entry for this new personal data about
  external users. Added: a threat, its mitigation, a risk-summary row,
  residual retention risk, and a change-log entry.
- Tests: tightened weak assertions and added an end-to-end test of the
  pre-approval-cookie return.

## Architecture

- P2: the admin route depends on services only through their `index.ts`.
  `test/architecture/dependency-rule.test.ts` passes.
- P3: `lastSeenAt` and `recordSeen` belong to the auth service. `llmCalls`
  and `lastEventAt` belong to the activity service.
- P4: the badge logic is a pure `engagementOf()` called by the route. The
  components only render.

## Remaining concerns

- The admin page parses the whole activity log on each load and lists
  projects once per user. That is acceptable at current scale; move it to
  SQL aggregates if the log grows.
- Activity-log retention is unbounded, a pre-existing gap now recorded in
  the threat model.
- Events with no `userId` are grouped under `system` and would be credited
  to a GitHub user literally named `system`. This is theoretical.
- Overlaps with #142 (`/admin/users`). Expect a rebase.
