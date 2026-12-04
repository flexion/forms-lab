---
status: working
---

# Story #142 — Capture requester contact details and email approval notifications

Issue: https://github.com/flexion/forms-lab/issues/142

## Problem

Outside users request access with one button. The app keeps only their GitHub
login, display name and avatar, and approving them notifies no one. The admin
has no way to reach a requester and the requester never learns they are in.

## Decisions

1. **Save what GitHub gives us at every sign-in, for every user.** The callback
   already fetches `/user` and (for non-env users) `/user/emails`. We fetch
   emails once, for all users, and persist both. Users who are not yet in the
   table get their details on their next sign-in; no backfill.
2. **Allowlist profile fields; don't store the raw `/user` payload.** With the
   `read:user` scope `/user` also returns account-internal data (plan,
   2FA status, disk usage, private repo counts) that is not contact
   information. We store the public, person-describing fields only:
   `id`, `name`, `company`, `location`, `blog`, `bio`, `email` (public email),
   `twitter_username`, `html_url`, `created_at`.
3. **All emails, with their flags.** One row per address: `email`, `primary`,
   `verified`, `visibility`. Replaced wholesale on each sign-in so removed
   addresses disappear.
4. **One casual, optional free-text note** on the request-access page,
   stored on the access request. Max 1000 characters (server truncates).
5. **Email is a separate service from Slack notifications.** Ops alerts go
   through the notify server to Slack; mail to users is a different audience
   and owner. New `src/services/email/` with an `EmailSender` interface.
   **The AWS SES SDK (`@aws-sdk/client-sesv2`) is isolated** to one file in
   that service (P2 dependency choice: isolate).
6. **Approval sends the email synchronously** in the approve request, then
   records the outcome on the access entry, so the admin page can say
   "email sent" or "not sent: <reason>". A failed send never blocks approval.
7. **Unconfigured email is a normal state.** With no `EMAIL_FROM`, the app
   uses a logging sender that sends nothing and reports `not configured`.
   Dev, tests and branch deployments work without SES.
8. **Only `main` sends mail.** Branch deployments omit `EMAIL_FROM`.
9. **Slack text from users is escaped.** The note, name and company are
   user-controlled; escape `&`, `<`, `>` in the Slack formatter so they can't
   produce `<!channel>` pings or disguised links.

## Data model (auth service owns all of it — P3)

`users` table — add nullable columns with an idempotent migration
(`ALTER TABLE ... ADD COLUMN` only when missing, checked via
`PRAGMA table_info`):

| column | from GitHub |
|---|---|
| github_id INTEGER | `id` |
| company TEXT | `company` |
| location TEXT | `location` |
| blog TEXT | `blog` |
| bio TEXT | `bio` |
| public_email TEXT | `email` |
| twitter_username TEXT | `twitter_username` |
| html_url TEXT | `html_url` |
| github_created_at TEXT | `created_at` (ISO string) |

New table `user_emails`:

```sql
CREATE TABLE IF NOT EXISTS user_emails (
  login TEXT NOT NULL,
  email TEXT NOT NULL,
  is_primary INTEGER NOT NULL,
  verified INTEGER NOT NULL,
  visibility TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (login, email)
)
```

`user_access` — add nullable columns: `note TEXT`,
`approval_email_sent_at INTEGER`, `approval_email_error TEXT`.

### Interfaces

```ts
// services/auth
interface GitHubUser { login; name: string | null; avatar_url; id?; company?; location?;
  blog?; bio?; email?; twitter_username?; html_url?; created_at? }   // all extra fields nullable

interface UserProfile { ...existing; githubId, company, location, blog, bio, publicEmail,
  twitterUsername, htmlUrl, githubCreatedAt: string | number | null; emails: UserEmail[] }
interface UserEmail { email: string; primary: boolean; verified: boolean; visibility: string | null }

interface UserStore {
  upsert(user: {...existing}): void                       // unchanged, still used
  saveGitHubProfile(ghUser: GitHubUser, emails: GitHubEmail[]): void  // profile + replace emails
  get(login): UserProfile | null                           // now includes details + emails
  exists(login): boolean
}
/** Primary verified email, else first verified, else null. */
function contactEmail(profile: UserProfile): string | null

interface AccessEntry { ...existing; note: string | null;
  approvalEmailSentAt: number | null; approvalEmailError: string | null }
interface AccessStore { ...existing;
  requestAccess(login: string, note?: string | null): void
  recordApprovalEmail(login: string, result: { sentAt: number } | { error: string }): void }

// services/email
interface EmailMessage { to: string; subject: string; text: string; html: string }
type EmailResult = { ok: true } | { ok: false; error: string }
interface EmailSender { readonly configured: boolean; send(m: EmailMessage): Promise<EmailResult> }
function createSesEmailSender(opts: { from: string; region: string }): EmailSender
function createLoggingEmailSender(): EmailSender   // configured=false, ok:false 'email not configured'
function createEmailSenderFromEnv(env): EmailSender
function renderAccessApprovedEmail(input: { name: string; login: string;
  deploymentUrl: string; deploymentName: string }): Omit<EmailMessage, 'to'>
```

`notes/` on fields: `name` on GitHub can be null; keep falling back to login.

## Flows

**Sign-in (`/auth/callback`)**: fetch profile → fetch emails once (all users;
on failure `[]`) → existing three-layer authorization unchanged, but reusing
the fetched emails → `userStore.saveGitHubProfile(ghUser, emails)` wherever
`upsert` is called today (both the new-requester branch and the final
persist).

**Request access (`POST /auth/request-access`)**: read optional `note` form
field, trim, cap 1000 chars, empty → null → `accessStore.requestAccess(login,
note)`. Slack `access.requested` details gain: contact email (or "no verified
email"), company if set, the note if set.

**Request page copy** (casual, optional, encourages submitting):

> **Tell us a little about yourself** (optional)
> Where you work, who sent you our way, what you'd like to try — whatever
> helps us say yes faster.

Textarea `name="note"`, `maxlength="1000"`, properly labelled; button stays
"Request Access".

**Approve (`POST /admin/users/approve`)**: approve → look up profile →
`contactEmail` → if none, record error `no verified email on file`;
otherwise render + send → record `sentAt` or `error`. Redirect as today.
Deployment URL = external origin + `resolveUrl('/')`; deployment name from
base path (same logic as the access-request notification).

**Admin page**: pending and approved rows show the contact email
(as `mailto:`), other emails with primary/verified flags, company,
location, profile link, and the note. Approved rows show
"Approval email sent <date>" or "Approval email not sent: <reason>".
Presentation stays stateless (P4): the route computes display data.

## Infrastructure

- Pulumi: `aws.sesv2.EmailIdentity` for the domain (when `domain` is
  configured) with the three DKIM CNAME records in the existing Route53
  zone; `RolePolicy` granting `ses:SendEmail` on that identity.
- SES sandbox exit is a manual AWS support request — documented, not
  automated. Until then, mail only reaches verified recipients.
- `deploy.nix`: write `EMAIL_FROM="Forms Lab <noreply@$DOMAIN>"` into
  `.env` only when `BRANCH = main`. (Branch apps stay unconfigured.)
- `.env.example`: document `EMAIL_FROM`.

## Security / threat model

New section "Hono application to SES (outbound email)" and updates to
"Browser to Hono application (authentication)":

- New personal data at rest (emails, profile, free-text note) in the
  per-deployment SQLite DB. Retention for denied/revoked users is not yet
  defined — residual risk, follow-up.
- Free text from unauthenticated-but-signed-in users: rendered via JSX
  (auto-escaped) on the admin page; escaped for Slack mrkdwn; plain text +
  escaped HTML in email (the note is never put in outbound mail).
- Email recipient is always the stored *verified* address, never a
  form-supplied one, so the approve action can't be used to mail arbitrary
  people. Content is a fixed template.
- IAM grant is scoped to the one SES identity.

## Out of scope

- Denial emails, digest/reminder emails, retention job, backfill of
  existing users, editing the note after submission.

## Testing

- Unit: user-store migration on an old-schema DB, `saveGitHubProfile`
  round-trip, email replacement, `contactEmail` precedence; access-store
  note + approval-email recording + migration; email template; logging
  sender; SES sender with injected client (no network); Slack escaping.
- Route: callback persists profile + emails for env, domain and requester
  paths; request-access stores trimmed/capped note and includes details in
  the notification; approve sends to the contact email, records success,
  records failure without blocking approval, handles no-email.
- Admin page renders details, flags and email status.
- Architecture test passes (new `email` service imported only via its
  `index.ts`).
