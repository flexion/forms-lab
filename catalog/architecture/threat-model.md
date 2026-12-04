---
status: working
tags: [architecture, security, threat-model]
---

# Threat Model

Trust boundary and data flow analysis for Forms Lab. Each section documents a boundary where data crosses between components with different trust levels, the threats at that crossing, current mitigations, and residual risk.

For methodology and rationale, see the [living threat model decision](../decisions/architecture/living-threat-model.md).

## System context

Forms Lab is a server-rendered web application that accepts government PDF forms, extracts structured data using an LLM, delivers a form-filling experience, and produces completed PDFs. The system uses git-based persistence, deploys to a single EC2 instance via GitHub webhooks, and will authenticate form creators via GitHub OAuth.

See [system overview](system-overview.md) and [data model](data-model.md) for full architecture details.

## Trust boundaries

### Browser to Caddy

**What crosses:** HTTPS requests from users (form creators and form fillers), static asset requests, OAuth callback redirects.

**Threats:**
- **TLS misconfiguration** -- weak cipher suites or expired certificates could allow interception of form data in transit.
- **Request smuggling** -- malformed HTTP requests could bypass routing rules.
- **DDoS** -- volumetric attacks against the public endpoint.

**Mitigations:**
- Caddy terminates TLS using a self-signed certificate (`tls internal`) because the current hostname is an AWS compute domain that Let's Encrypt will not issue certificates for. Traffic is encrypted in transit, but clients cannot verify the server's identity through a trusted CA chain.
- Caddy's HTTP parser rejects malformed requests.
- No DDoS mitigation currently; single EC2 instance is the only target.

**Residual risk:** Self-signed TLS means browsers will show certificate warnings and users must manually trust the connection. A MITM attacker could present their own self-signed certificate. Acceptable for a class project with known users; a production deployment would use a custom domain with CA-issued certificates. DDoS against a single instance with no upstream protection is also unmitigated.

### Caddy to Hono application

**What crosses:** Proxied HTTP requests (headers, body, query params) over localhost.

**Threats:**
- **Header injection** -- Caddy forwards headers that the app trusts (e.g., `X-Forwarded-For`). A misconfigured proxy could allow clients to spoof these.
- **Path traversal** -- subpath routing (`/main/`, `/slice-1/`) maps to branch-specific processes. Malformed paths could route to unintended processes.

**Mitigations:**
- Caddy's default `reverse_proxy` behavior sets `X-Forwarded-For` and related headers. No explicit header stripping or `trusted_proxies` directives are configured.
- Subpath routing uses prefix matching in Caddy config; branch-specific routes are loaded from `/srv/forms-lab/caddy.d/branch-*.caddy` files.
- Communication is localhost-only; not exposed to the network.

**Residual risk:** Low. Internal-only communication. The application does not currently rely on forwarded headers for security decisions, so header spoofing is not exploitable in the current architecture.

### Hono application to form project repos

**What crosses:** Reads and writes to bare git repos at `${REPOS_PATH}/<slug>.git`. Each form project has its own repo containing spec JSON, form JSON, confidence data, and the source PDF. The app invokes git via `Bun.spawn` — no working tree is ever checked out. The `ProjectStore` in SQLite acts as a lightweight index (slug, status, owner, fork provenance); the git repos are the source of truth for spec content.

**Threats:**
- **Path traversal** -- user-controlled input (project names) could be used to read or write files outside `REPOS_PATH`.
- **Command injection** -- slug or path values passed to `git --git-dir` arguments could be interpreted as options or shell metacharacters.
- **Arbitrary file write** -- a malicious PDF filename or project slug could overwrite application code or configuration.
- **Orphaned index rows** -- a git operation that fails mid-flight could leave a SQLite row referencing a nonexistent repo, leading to stuck "extracting" projects.
- **Data integrity** -- concurrent writes against the same bare repo's index file could corrupt commits.
- **Stale data on detached HEAD** -- a bug in the commit flow could advance `refs/heads/main` to a commit that doesn't include all expected files.

**Mitigations:**
- Slugs are generated server-side via `slugify()` (lowercase alphanumerics + hyphens, extension stripped, duplicates handled with numeric suffixes). User input never flows directly into paths.
- `Bun.spawn` uses an argv array rather than shell interpolation, so metacharacters in arguments are passed verbatim to `git` as single arguments rather than being shell-evaluated.
- Git operations always target `repoDir(slug)` which joins against a fixed `REPOS_PATH` base.
- `ProjectService.createProject` is atomic: if `repo.init()` or the initial `repo.commit()` throws, the just-inserted `ProjectStore` row is deleted before the error is rethrown.
- Each `commit()` call uses a fresh `GIT_INDEX_FILE` (named with `crypto.randomUUID()`) to avoid cross-request index collisions and is cleaned up in a `finally` block.
- Extraction is fire-and-forget but errors are captured in `.catch()` and written back to the `error` column on the index row.
- PDF uploads are capped by Hono's body parser at the server level.

**Residual risk:** Slug collisions are resolved by appending `-2`, `-3`, etc., but this does not prevent a malicious user from enumerating slugs by trial. Path traversal is prevented by slug generation, but a bug that allowed raw user input to reach `repoDir()` would be serious — worth keeping the enforcement visible in code review. No cleanup job reaps orphaned `source/*.pdf` blobs or confidence files from deleted projects; disk usage grows monotonically with project churn. The atomic createProject fix does not cover a server crash between the SQLite insert and the git operations — a restart may leave stuck rows that require manual cleanup or a future reaper script.

### Browser to read-only git HTTP

**What crosses:** Anonymous HTTP GET requests to `/git/<slug>.git/*`. Caddy serves the bare repo directory as static files using the dumb HTTP transport. Anyone can `git clone` any project.

**Threats:**
- **Information disclosure** -- every form project, including its source PDF and extracted data, is publicly clonable. A project containing PII would leak that PII to anyone who knows the slug.
- **Slug enumeration** -- slugs are human-readable and sometimes sequential (`-2`, `-3`), making directory scanning cheap.
- **Stale refs** -- `git update-server-info` must be called after every ref update for dumb HTTP clients to see new commits. If it fails, clones may return stale data.
- **Directory listing exposure** -- Caddy's `file_server browse` enables directory listing, which reveals the slug namespace.

**Mitigations:**
- Platform policy: git projects are intentionally public. There is no project-level visibility control; anything uploaded is published.
- Fixtures and test data currently contain no real PII.
- `form-project-repo.ts` calls `git update-server-info` as the final step of every commit.
- Only Caddy's `file_server` has access; there is no write path over HTTP — the app is the sole writer to the bare repos.

**Residual risk:** This is by design — Forms Lab positions itself as a "forms forge" where transparency is a feature. The residual risk is that users do not expect their uploads to be publicly clonable. The UI surfaces the clone URL prominently on the project page, but there is no onboarding step that makes "public by default" explicit before an upload. A future iteration should add a visibility setting or at minimum a consent banner on the upload form. Directory listing makes slug enumeration trivial; removing `browse` from the Caddy handler would raise the bar slightly but does not change the fundamental public-by-default posture.

### Hono application to ProjectService (permission enforcement)

**What crosses:** Requests from route handlers for project reads, mutations, and forks. The service takes the requesting `SessionUser | null` and decides whether the operation is permitted.

**Threats:**
- **Missing ownership check** -- a route handler that calls the store directly, bypassing the service, would skip permission enforcement.
- **Broken permission predicate** -- a bug in `requireOwner` or `resolveProject` could allow non-owners to mutate projects.
- **TOCTOU on ownership** -- a project could theoretically change owners between the check and the mutation, though there is currently no path that does this.
- **Fork under wrong identity** -- the fork path writes a new `project.json` and SQLite row; a bug could let a user fork a project under a different login.

**Mitigations:**
- All project mutations flow through `ProjectService`. Route handlers are thin wrappers that parse requests, call the service, and render responses. The service throws typed errors (`UnauthenticatedError`, `ForbiddenError`, `NotFoundError`, `BadRequestError`) that the route catches and maps to HTTP status codes.
- `resolveProject(owner, slug)` refuses to return a project when the URL's owner does not match `project.createdBy`, preventing access via a mismatched URL.
- `requireOwner(project, user)` is a single helper used by every mutating method (`deleteProject`, `retryExtraction`, future editors).
- 25 service-layer unit tests cover the permission matrix directly (owner/non-owner/anonymous × each mutation), independent of HTTP semantics.
- 34 route integration tests exercise the same paths end-to-end with real sessions, confirming that the route → service wiring enforces permissions in practice.

**Residual risk:** A future developer could add a route that talks to the store directly, bypassing the service. Convention alone protects this; there is no lint rule or architectural test that forbids it. Collaborators (multiple writers per project) and organization-scoped ownership are out of scope — when they land, the simple `createdBy === user.login` check must be replaced with a collaborator table and the permission helpers updated.

### Hono application to Claude API

**What crosses:** PDF content sent for extraction, structured specs returned. API key sent with every request.

**Threats:**
- **API key exposure** -- key leaked in logs, error messages, or client responses.
- **Data exfiltration** -- PDF content (potentially containing PII) sent to external API.
- **Prompt injection** -- malicious content in uploaded PDFs could manipulate the extraction prompt.
- **Response manipulation** -- a compromised or spoofed API response could inject malicious content into generated specs.

**Mitigations:**
- API key stored as environment variable, not hardcoded. Managed via AWS Secrets Manager, fetched by IAM instance role at service start.
- Claude API uses HTTPS; data encrypted in transit.
- PDF extraction uses a structured prompt with output schema validation; extracted specs are validated against TypeScript types before persistence.
- LLM service uses strategy pattern (`PdfExtractor` interface) allowing implementation swaps without changing calling code.

**Residual risk:** PDF content is sent to Anthropic's API -- acceptable per Anthropic's data handling policies, but government forms may contain sensitive data. A production system would evaluate data residency requirements. Prompt injection in PDFs is partially mitigated by output validation but not fully preventable.

### GitHub to webhook listener

**What crosses:** Push event payloads containing repository, branch, and commit metadata. Delivered over HTTPS to a public endpoint.

**Threats:**
- **Webhook forgery** -- an attacker sends fake push events to trigger unauthorized deployments.
- **Replay attacks** -- a valid webhook payload is captured and replayed to re-deploy an older (potentially vulnerable) commit.
- **Information disclosure** -- webhook payloads contain repository metadata; the listener endpoint reveals that the deploy system exists.

**Mitigations:**
- HMAC-SHA256 signature validation using `X-Hub-Signature-256` header with constant-time comparison (`timingSafeEqual`). Webhook secret managed via AWS Secrets Manager.
- The webhook listener validates the signature before processing any payload.
- Listener binds to localhost:9000 and is accessed via Caddy's `/.webhook` reverse proxy path, not as a separate public endpoint. This means webhook traffic also benefits from Caddy's TLS termination and HTTP parsing.
- Only ports 22, 80, and 443 are open in the firewall; port 9000 is not directly accessible.

**Residual risk:** No replay protection (GitHub webhooks don't include nonce or timestamp validation). An attacker with a captured valid payload could replay it, but the effect is re-deploying the same commit -- not deploying arbitrary code. Acceptable for this project.

### Webhook listener to deploy pipeline

**What crosses:** Branch name and commit SHA extracted from validated webhook payload, used to trigger deployment scripts.

**Threats:**
- **Command injection** -- branch names or commit SHAs injected into shell commands could execute arbitrary code.
- **Caddy config injection** -- branch names are written directly into Caddy config files (`branch-$UNIT_NAME.caddy`). A branch name containing Caddy syntax characters could inject arbitrary directives.
- **Unauthorized code execution** -- the deploy script pulls and runs code from the repository; a compromised repository means compromised deploys.
- **Resource exhaustion** -- rapid successive deploys could exhaust system resources.

**Mitigations:**
- HMAC signature verification constrains deploy triggers to GitHub, so branch names come from a trusted source.
- Branch names are sanitized with `tr '/' '-'` for filesystem and systemd unit names. Shell variables are double-quoted.
- Deploy script tooling is Nix-packaged (`writeShellScriptBin` with absolute paths to `git`, `bun`, `jq`). Application dependencies are resolved at deploy time from the lockfile via `bun install`.
- Services run under a dedicated `forms-lab` user with passwordless sudo limited to restarting app services and reloading Caddy. No systemd sandboxing or resource limits are configured.

**Residual risk:** No branch name validation beyond `tr '/' '-'` -- special characters in branch names could affect Caddy config or shell behavior. The risk is constrained by HMAC verification (only GitHub can trigger deploys) but a compromised repository could exploit this. Repository compromise also leads to arbitrary code execution on the server, mitigated by GitHub branch protection rules and required reviews.

### Browser to Hono application (authentication)

**What crosses:** OAuth authorization codes, encrypted session cookies, user identity information (login, display name, avatar URL). At every sign-in the callback also reads the user's GitHub email addresses (with primary/verified flags) and an allowlist of public profile fields (company, location, blog, bio, public email, Twitter username, profile URL, account creation date), and persists them. Access requesters may submit an optional free-text note (max 1000 characters) with their request. Approved users' authenticated requests also update a throttled `user_access.last_seen_at` timestamp.

**Threats:**
- **Session hijacking** -- stolen session cookies used to impersonate authenticated users.
- **Session cookie tampering** -- attacker modifies cookie payload to change identity.
- **CSRF** -- cross-site requests that perform state-changing actions (sign-out) using the user's session.
- **OAuth token theft** -- authorization codes intercepted during the OAuth redirect flow.
- **Privilege escalation** -- users gaining authoring access without proper GitHub repo permissions.
- **Open redirect** -- attacker crafts sign-in URL with `returnTo` pointing to external site.
- **Session fixation** -- attacker sets a known session cookie before user authenticates.
- **Authentication mistaken for authorization** -- a valid session cookie held by a GitHub user who is *not* approved. The request-access flow deliberately issues a temporary session to unapproved requesters so the request page knows who they are, and revoked users may still hold cookies minted before revocation. Until 2026-12-04 the session reader set `user` for any decryptable cookie and the approval check lived only in `requireAuth(accessStore)` on `/admin/*`, `/new`, `/settings` and top-level `/forms`. Routes that checked only `user` presence or ownership — `POST /:owner/:slug/fork` (then edit/authoring routes on the fork, which run paid LLM pipelines), `POST /:owner/:slug/compare/:range/comments`, and the project-scoped `/:owner/:slug/forms/*` router (mounted without an access store) — admitted pending, revoked and no-entry users.
- **Personal data at rest** -- email addresses, profile details and request notes stored in the per-deployment SQLite database could be exposed by a host compromise, a leaked backup, or an admin page bug.
- **Stored XSS / markup injection via user-controlled text** -- the request note, display name, company and other profile fields are attacker-controlled (any GitHub user can sign in and request access) and are shown to admins on `/admin/users` and in Slack.
- **Script URLs in profile links** -- GitHub's `blog` field is free text; rendered as an `href` it could carry a `javascript:` URL.
- **Admin-visible activity data about external users** -- `/admin/users` shows, for each approved user (including external, non-Flexion users), last sign-in (`users.updated_at`), last active (latest of `user_access.last_seen_at`, sign-in and activity-log events), project count, and all-time AI call count and estimated cost. This is personal data about third-party users; exposure beyond admins, or retention beyond its purpose, would be a privacy harm.

**Mitigations:**
- Session cookies use AES-GCM encryption with PBKDF2-derived key (100k iterations, SHA-256) and random 12-byte IV per session. Cookie attributes: `HttpOnly`, `SameSite=Lax`, 7-day max-age. `Secure` flag set in production.
- No access tokens or secrets stored in session -- only user profile data (login, name, avatar URL). GitHub OAuth tokens are used server-side only during callback and immediately discarded.
- OAuth state parameter carries `returnTo` path as JSON. Authorization codes are exchanged server-to-server with client secret.
- Authorization checks verify GitHub repo write/admin permission via collaborator API -- authentication alone is insufficient.
- Public routes include `/` (landing), `/:owner` (profile), `/:owner/:slug` (project overview), `/:owner/:slug/{tree,blob,commits,commit}/*` (git browsing), `/catalog/*`, `/health`, `/static/*`, and `/git/*`. Routes that mutate state (`/new`, `/:owner/:slug/settings`, `/:owner/:slug/fork`) require auth. Ownership is additionally enforced at the service layer for mutations — see "Hono application to ProjectService" above.
- Access is resolved centrally, once per request, by `sessionReader(accessStore)`: after decrypting the cookie it looks up the user's access entry. Only an `approved` entry populates `c.get('user')`, so every route that checks `user` is approval-gated by default. A pending or no-entry session is exposed only as `c.get('requester')`, which only the request-access auth pages read; everywhere else the requester appears signed out. A revoked user's cookie is deleted. The one exception for a missing entry is a login in `ALLOWED_USERS`: those are approved at sign-in, but each deployment has its own access database, so a cookie minted on another branch can arrive before the row exists; the env allowlist is treated as authoritative for them. `ALLOWED_EMAIL_DOMAINS` users cannot be re-verified without an OAuth token, so on a deployment with no row they appear signed out until they sign in there. `requireAuth()` now only checks for an approved `user`. Covered by `test/auth-approval-gate.test.ts`, `test/auth-middleware.test.ts` and `test/server.test.ts`.
- `last_seen_at` is written only by `sessionReader` for an `approved` access row (never pending, revoked, no-row or env-fallback sessions), at most once per user per 15 minutes (`LAST_SEEN_THROTTLE_SECONDS`, enforced in the `UPDATE ... WHERE`); a user can only update their own value, write failures never fail the request, and it is cleared on revoke/deny. There is deliberately no page-view or clickstream logging -- a single "most recent" timestamp and aggregates only. The engagement columns render only on `/admin/users`, behind `requireAuth()` and `requireAdmin()` (`ADMIN_USERS`); GitHub-sourced names and logins are rendered as escaped JSX text. Covered by `test/access-store.test.ts`, `test/auth-middleware.test.ts`, `test/admin-routes.test.ts` and `test/admin-engagement.test.ts`.
- Sign-out is POST-only (form submission), preventing GET-based CSRF. SameSite=Lax prevents cross-origin POST cookie sending.
- Session cookie is only created after successful OAuth callback with a fresh random IV, so pre-set cookies are simply invalid.
- Profile fields are allowlisted rather than storing the raw `/user` payload, so account-internal data (plan, 2FA status, private repo counts) is never persisted. Emails are replaced wholesale at each sign-in, so removed addresses disappear.
- The admin page renders all user-controlled text through Hono JSX, which escapes it; the note is shown as plain text with `white-space: pre-line` (no raw HTML anywhere). The `blog` value is only linked when it parses as an `http(s)` URL; anything else is shown as text. The GitHub profile link is used only when it starts with `https://github.com/`.
- Slack notifications escape `&`, `<` and `>` in user-supplied text (note, name, company), so it cannot produce `<!channel>` pings or disguised links.
- The note is never included in outbound email (see "Hono application to SES").
- `/admin/users` and its actions require an admin (`requireAdmin`); state changes are POST-only under `SameSite=Lax` cookies.

**Residual risk:** The `returnTo` parameter is not validated against a whitelist of internal paths -- an attacker could craft a sign-in link that redirects to an external site after authentication. Mitigation: validate that `returnTo` starts with `/` and does not contain `//` or protocol schemes. No server-side session revocation -- sessions rely on cookie expiry (7 days). No PKCE in the OAuth flow (GitHub OAuth Apps do not support PKCE; only GitHub Apps do). No rate limiting on the OAuth callback endpoint beyond GitHub's own rate limits. Contact details and notes are kept indefinitely: there is no retention or deletion policy for denied or revoked users, and the database holds them in plain text (follow-up). Any signed-in GitHub user can create a pending request with a note, so the admin page can be spammed; there is no rate limit on access requests. `sign_in` activity events, `users.updated_at` and AI-usage records have no retention limit and are kept after revoke/deny; each branch deployment keeps its own copy.

### Hono application to SES (outbound email)

**What crosses:** When an admin approves an access request, the app sends one email through Amazon SES (`@aws-sdk/client-sesv2`, isolated to `src/services/email/ses-sender.ts`) to the requester's stored contact address, using the EC2 instance role's credentials. The message carries the requester's display name and login and a link to the deployment.

**Threats:**
- **Mail to arbitrary recipients** -- an attacker uses the approve action to send mail to addresses they choose (spam or phishing relay).
- **Content injection** -- user-controlled text (name, note) placed into an email to phish the recipient or inject HTML.
- **Credential misuse** -- the instance role's SES permission is used to send other mail from the domain.
- **Spoofing the sender domain** -- third parties send mail claiming to be from the Forms Lab domain.
- **Send failure blocks access** -- SES errors or throttling prevent a user from being approved.

**Mitigations:**
- The recipient is always the requester's stored **verified** GitHub address (primary verified, else first verified), never a form-supplied value. The approve route takes only a login, and sends only when that login had a pending or revoked access entry that this request approves; unknown or already-approved logins get no mail.
- Content is a fixed template (`renderAccessApprovedEmail`). Only the display name, login, deployment name and deployment URL are interpolated; all are HTML-escaped in the HTML part. The free-text note is never put in outbound mail.
- The IAM policy grants only `ses:SendEmail` on the one SES domain identity, provisioned by Pulumi. Easy DKIM records are published in Route53 so receivers can authenticate the domain.
- Only `main` sends mail: branch deployments omit `EMAIL_FROM` and use a logging sender that sends nothing.
- `send` never throws; approval is committed before sending, and the outcome (`sentAt` or an error reason) is recorded on the access entry and shown on the admin page.

**Residual risk:** The SES account starts in the sandbox, where mail only reaches verified recipients; leaving it is a manual AWS support request, and until then most approval emails fail with a recorded error. No SPF or DMARC record is published yet, so DKIM alone authenticates the domain. A compromised host can send mail as the domain within SES quotas. Requester email addresses are disclosed to AWS SES as a processor.

### Hono application to LLM (form shaping)

**What crosses:** FormSpec and DataCollectionSpec sent to LLM for suggested edits. LLM-generated FormSpec mutations returned and validated before persistence.

**Threats:**
- **Prompt injection via form content** -- malicious field labels, group names, or page titles in the FormSpec could manipulate LLM behavior to produce unexpected output.
- **Data leakage** -- FormSpec structure and field metadata sent to external LLM API could reveal sensitive information about the form domain.
- **Response manipulation** -- compromised or malicious LLM response could inject invalid data structures or attempt to bypass validation.
- **Strategy misconfiguration** -- incorrect LLM strategy registration could route requests to unintended models or APIs.
- **Unauthorized FormSpec mutation** -- unauthenticated or non-owner users attempting to modify form structure.
- **LLM cost abuse via refinement loop** — an authenticated project owner can submit refinement feedback repeatedly, driving unbounded LLM calls. Each call costs real money and takes seconds to complete.
- **Prompt injection via `previousAttempt.feedback`** — refinement feedback is concatenated into the shaping prompt. A project owner could craft feedback that attempts to manipulate later LLM behavior. Attacker must already be authenticated and own the project, so severity is low; worth recording the surface.

**Mitigations:**
- LLM receives only FormSpec and DataCollectionSpec structure (field labels, groups, pages) -- no user-submitted PII or form filling data is sent.
- All LLM output is validated against the FormSpec Zod schema before acceptance; invalid responses are rejected entirely and not persisted.
- Form shaping routes (`GET /:owner/:slug/edit`, `POST /:owner/:slug/edit/intent`, `POST /:owner/:slug/edit/save`, `POST /:owner/:slug/edit/undo`) verify the authenticated user owns the project; only the owner can trigger LLM-assisted edits or commit a staged batch.
- `POST /:owner/:slug/edit/save` enforces optimistic concurrency via a `parentSha` guard and returns `409` on stale parent — two tabs cannot silently clobber each other.
- Every FormSpec change is committed to git with the user's intent as the commit message and the authenticated user as the author, providing an immutable audit trail.
- LLM strategies are registered at server startup via the `FormShapingStrategyRegistry`; strategies are not user-configurable at runtime.
- Communication with external LLM APIs uses HTTPS; credentials managed via environment variables and AWS Secrets Manager.

**Residual risk:** Prompt injection via form field labels is partially mitigated by output validation but cannot be fully prevented -- a carefully crafted label could influence the LLM to produce valid but unexpected suggestions. The risk is limited because the LLM cannot produce invalid FormSpec output (schema validation rejects it) and cannot directly modify the filesystem (mutations are applied by authenticated application code). FormSpec metadata sent to the LLM could reveal domain-specific information about government forms, acceptable per the LLM provider's data handling policies but a consideration for production deployments with sensitive form domains.

### Hono application to PDF output (completed PDF download)

**What crosses:** Submission data (user-provided form values) is read from SQLite, combined with a field mapping from the git repo, and written into the AcroForm fields of the source PDF. The filled PDF is streamed to the authenticated user's browser.

**Threats:**
- **Unauthorized submission access** -- a user downloads another user's completed submission as a PDF.
- **Submission data in PDF metadata** -- pdf-lib may write metadata (author, producer) into the output PDF, leaking system internals.
- **PDF injection via field values** -- submission data containing special characters could exploit PDF rendering bugs in viewers, though AcroForm text fields are text-only (no markup interpretation).
- **Field mapping tampering** -- a compromised field-mapping.json could map sensitive fields to unexpected PDF locations or omit critical fields, producing a misleading output document.

**Mitigations:**
- The download route verifies `submission.ownerId === user.login` before producing the PDF. Returns 404 for non-owners (information-leakproof).
- pdf-lib writes field values as plain text into existing AcroForm fields; no JavaScript, annotation, or action injection is possible via `setText()`.
- Field mapping is stored in the git repo alongside the spec — versioned, auditable, and only writable by the project owner through authenticated extraction or the shaping workflow.
- Source PDFs are read from the `main` branch; field mappings are read at the `specVersion` SHA the submission was created against, ensuring consistency.

**Residual risk:** If a project owner edits the field mapping maliciously after submissions exist, old submissions downloaded with the new mapping could display data in wrong fields. Mitigated by pinning downloads to the `specVersion` SHA. The pdf-lib dependency is an additional supply-chain surface; it has no native bindings and runs in pure JavaScript, limiting blast radius.

## Non-data-flow threats

### Dependency supply chain

**Threat:** Compromised npm packages introduce malicious code.

**Mitigations:** Lock file (`bun.lock`) pins exact versions. Dependabot or manual review for updates. Small dependency footprint (Hono, markdown-it, few others).

**Residual risk:** Transitive dependencies are not audited individually. Acceptable given the small dependency tree.

### Infrastructure access

**Threat:** Unauthorized SSH access to the EC2 instance.

**Mitigations:** SSH key-based authentication only (no password auth, root login prohibited except by key). NixOS declarative configuration means the server state is reproducible and auditable.

**Residual risk:** The AWS security group allows SSH from all IPs (`0.0.0.0/0`), so the SSH port is exposed to the internet. Key-based auth prevents brute-force password attacks, but a compromised SSH key grants full server access from any network. Key rotation and access review are manual processes. Restricting the security group to known IPs would reduce exposure.

### Secrets management

**Threat:** API keys, webhook secrets, or OAuth credentials exposed in code, logs, or error messages.

**Mitigations:** Secrets managed via AWS Secrets Manager, fetched at service start by the EC2 instance's IAM role. No secrets stored on disk or in the repository. Environment variables used at runtime, never hardcoded. Error messages and logs must not include secret values (aligned with Flexion security-compliance practices).

**Residual risk:** Secrets are held in process memory at runtime. A server compromise or memory dump could expose them. The deploy script writes OAuth secrets to per-branch `.env` files on disk for branch app services. The IAM role grants access to all `forms-lab/*` secrets; a compromised service can read secrets intended for other services. Acceptable for single-instance deployment.

## Risk summary

| Threat | Boundary | Likelihood | Impact | Mitigation | Status |
|--------|----------|-----------|--------|------------|--------|
| Self-signed TLS | Browser-Caddy | Certain | Medium | TLS encryption in transit, but no CA chain | Accepted |
| DDoS against public endpoint | Browser-Caddy | Medium | High | None | Accepted |
| Path traversal via user input | Hono-Filesystem | Low | High | Slug generation, path validation | Mitigated |
| API key exposure in logs | Hono-Claude API | Low | High | Env vars, AWS Secrets Manager | Mitigated |
| PDF data sent to external API | Hono-Claude API | Certain | Medium | Anthropic data policies, HTTPS | Accepted |
| Prompt injection via PDF content | Hono-Claude API | Medium | Medium | Output validation, type checking | Partially mitigated |
| Webhook forgery | GitHub-Webhook | Low | High | HMAC-SHA256 validation | Mitigated |
| Webhook replay | GitHub-Webhook | Low | Low | Re-deploys same commit | Accepted |
| Caddy config injection via branch name | Webhook-Deploy | Low | High | HMAC verification, `tr` sanitization | Partially mitigated |
| Command injection in deploy | Webhook-Deploy | Low | Critical | HMAC verification, quoted variables, Nix packaging | Partially mitigated |
| Repository compromise | Webhook-Deploy | Low | Critical | Branch protection, required reviews | Partially mitigated |
| Session hijacking | Browser-Hono Auth | Medium | High | AES-GCM encrypted cookies, HttpOnly, SameSite=Lax | Mitigated |
| Unapproved/revoked session used as authorization | Browser-Hono Auth | High | High | Central approval check in `sessionReader`; requesters exposed only to auth pages | Mitigated |
| Over-exposure/retention of external users' activity data | Browser-Hono Auth | Low | Medium | Admin-only view (requireAuth + requireAdmin), single throttled timestamp cleared on revoke, no clickstream | Partially mitigated |
| Open redirect via returnTo | Browser-Hono Auth | Low | Medium | None -- returnTo not validated | Unmitigated |
| Stored XSS via request note or profile fields | Browser-Hono Auth | Medium | High | JSX escaping on admin page, Slack escaping, http(s)-only links | Mitigated |
| Contact data kept for denied/revoked users | Browser-Hono Auth | Certain | Medium | None -- no retention policy yet | Accepted (follow-up) |
| Approval email to arbitrary recipient | Hono-SES | Low | Medium | Recipient is stored verified address; admin-only POST; fixed template | Mitigated |
| SES credential misuse | Hono-SES | Low | Medium | IAM scoped to `ses:SendEmail` on one identity | Partially mitigated |
| Approval emails undelivered (SES sandbox) | Hono-SES | Certain | Low | Outcome recorded and shown to admin; manual sandbox exit | Accepted |
| Prompt injection via form labels | Hono-LLM (form shaping) | Medium | Medium | Output validation, Zod schema enforcement | Partially mitigated |
| FormSpec metadata leakage | Hono-LLM (form shaping) | Certain | Low | HTTPS, LLM provider data policies | Accepted |
| Unauthorized FormSpec mutation | Hono-LLM (form shaping) | Low | High | requireAuth + requireOwner middleware | Mitigated |
| LLM strategy misconfiguration | Hono-LLM (form shaping) | Low | Medium | Server startup registration, not user-configurable | Mitigated |
| Refinement-loop cost abuse | Hono-LLM (form shaping) | Low | Medium | Authentication + ownership check; no rate limit yet | Partially mitigated |
| Refinement-feedback prompt injection | Hono-LLM (form shaping) | Low | Low | Output validation, Zod schema enforcement | Partially mitigated |
| Dependency supply chain | N/A | Low | High | Lock file, small dependency tree | Partially mitigated |
| SSH open to all IPs | Infrastructure | Medium | Critical | Key-based auth only, no password | Partially mitigated |
| Secrets exposure on host | Infrastructure | Low | Critical | AWS Secrets Manager, IAM role | Partially mitigated |
| Path traversal via slug | Hono-Form project repos | Low | High | Server-side slug generation, argv-based git invocation | Mitigated |
| Orphaned project rows on git failure | Hono-Form project repos | Low | Low | Atomic createProject with rollback | Mitigated |
| Server crash during project creation | Hono-Form project repos | Low | Low | None — may require manual cleanup | Accepted |
| PII disclosure via public git clone | Browser-Git HTTP | Medium | High | Platform policy: projects are public by design | Accepted |
| Slug enumeration via directory listing | Browser-Git HTTP | Certain | Low | Intentional public browsing | Accepted |
| Non-owner bypass of mutations | Hono-ProjectService | Low | High | Service-layer permission checks, 59 unit + integration tests | Mitigated |
| Direct store access bypassing service | Hono-ProjectService | Low | High | Convention only — no architectural test | Partially mitigated |
| Unauthorized submission PDF download | Hono-PDF output | Low | High | Ownership check (ownerId === user.login), 404 for non-owners | Mitigated |
| Field mapping tampering | Hono-PDF output | Low | Medium | Git-versioned, pinned to specVersion SHA | Mitigated |

## Change log

| Date | Story/PR | Change |
|------|----------|--------|
| 2026-04-09 | #14 | Initial threat model covering Slice 0 architecture |
| 2026-04-09 | #14 | Corrected mitigations to match actual infrastructure after deploy PR #12 merge |
| 2026-04-09 | #11 / Story 2 | Updated authentication boundary from planned to implemented; added open redirect risk |
| 2026-04-14 | #50 / Story 3 | Replaced filesystem boundary with bare git repo boundary (form project storage moved to managed bare repos). Added new boundaries for read-only git HTTP serving and ProjectService permission enforcement. Updated auth boundary for user-scoped routes. |
| 2026-04-14 | Story 4 | Added LLM form shaping trust boundary; prompt injection, unauthorized mutation, and data leakage threats |
| 2026-04-15 | Story 4 v2 | Replaced full-spec rewrite with command-based shaping. LLM uses AI SDK tool-use mode to emit validated domain commands. Each command is individually executable and auditable. Command schemas replace free-form JSON validation as the primary integrity boundary for LLM output. |
| 2026-04-17 | Story 4 review + PR #54 | Updated shaping route references for unified `/edit/save` (single commit endpoint, `parentSha` optimistic-concurrency guard). Added refinement-loop abuse and refinement-feedback prompt-injection threats surfaced in story-4 code review. |
| 2026-04-18 | Story 7 | Added PDF output trust boundary for completed PDF download. Threats: unauthorized access, field mapping tampering. Both mitigated. |
| 2026-05-02 | PR #122 | Updated secrets management references from sops-nix to AWS Secrets Manager. Updated residual risk for secrets to reflect IAM role fetch pattern and .env files on disk. |
| 2026-12-04 | fix/auth-require-approved | Authentication boundary: documented a live hole where any valid session cookie (pending requesters, revoked users, users with no access entry) passed `user`-presence and ownership checks on fork, compare comments and project-scoped form routes. Fixed centrally: `sessionReader(accessStore)` sets `user` only for approved users and exposes others as `requester` for the request-access pages; revoked cookies are cleared. |
| 2026-12-04 | #142 | Added "Hono application to SES (outbound email)" boundary for approval emails. Updated authentication boundary for stored GitHub emails, profile details and the free-text request note (escaping on admin page and Slack, never in email). Added residual risk: no retention policy for denied/revoked users. |
| 2026-12-07 | #145 | Authentication boundary: added throttled `user_access.last_seen_at` (approved users only, cleared on revoke/deny) and admin-only engagement columns on `/admin/users` (last sign-in, last active, projects, AI calls/cost, "Approved, not yet returned"). New personal data about external users; no clickstream logging. Noted unbounded retention of activity-log data as residual risk. |

## Sources

- [System overview](system-overview.md)
- [Data model](data-model.md)
- [Deployment architecture](deployment.md)
- [Caddy reverse proxy decision](../decisions/infrastructure/caddy-reverse-proxy.md)
- [GitHub webhook deploys decision](../decisions/infrastructure/github-webhook-deploys.md)
- [Nix-built processes decision](../decisions/infrastructure/nix-built-processes.md)
- [Story #142 design: access request contact details and approval email](https://github.com/flexion/forms-lab/blob/main/notes/story-142-access-request-contact-details/design.md)
