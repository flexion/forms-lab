import type { FC } from 'hono/jsx'
import { ScrollableTable } from '../../../../design-system/components/flex-table'
import { resolveUrl } from '../../../../shared/base-path'

export interface AdminEmailView {
  address: string
  primary: boolean
  verified: boolean
}

/** Outcome of the approval email, or null when none was attempted. */
export type ApprovalEmailStatus =
  | { sent: true; date: string }
  | { sent: false; reason: string }
  | null

/** Display data for one user row; computed by the route (P4). */
export interface AdminUserRow {
  login: string
  name: string
  avatarUrl: string | null
  source: string
  requestedDate: string | null
  decidedBy: string | null
  contactEmail: AdminEmailView | null
  otherEmails: AdminEmailView[]
  bio: string | null
  /** `href` is null when the value isn't safe to link; shown as text. */
  publicEmail: { label: string; href: string | null } | null
  socialHandle: { label: string; href: string | null } | null
  company: string | null
  location: string | null
  /** `href` is null when the value isn't a safe http(s) URL; shown as text. */
  blog: { label: string; href: string | null } | null
  profileUrl: string
  githubCreatedDate: string | null
  note: string | null
  approvalEmail: ApprovalEmailStatus
}

/** Whether an approved user came back, and what they did; computed by the route. */
export interface AdminEngagement {
  decidedAt: number | null
  lastSignInAt: number | null
  lastActiveAt: number | null
  notYetReturned: boolean
  projectCount: number
  aiCalls: number
  aiCost: number
}

/** Unix seconds as "YYYY-MM-DD HH:MM UTC". */
function formatUtc(at: number): string {
  return `${new Date(at * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

/** Unix seconds as a UTC timestamp, or "Never". */
const Timestamp: FC<{ at: number | null }> = ({ at }) => {
  if (at === null) return <span class="text-muted">Never</span>
  return (
    <time datetime={new Date(at * 1000).toISOString()}>{formatUtc(at)}</time>
  )
}

const AiUsage: FC<{ calls: number; cost: number }> = ({ calls, cost }) =>
  calls === 0 ? (
    <span class="text-muted">None</span>
  ) : (
    <span>
      {calls} {calls === 1 ? 'call' : 'calls'} (~${cost.toFixed(2)})
    </span>
  )

const NotYetReturnedBadge: FC<{ decidedAt: number | null }> = ({
  decidedAt,
}) => (
  <span
    class="badge"
    data-variant="attention"
    title={
      decidedAt
        ? `Approved ${formatUtc(decidedAt)}; no sign-in, visit or activity since`
        : undefined
    }
  >
    Approved, not yet returned
  </span>
)

const UserIdentity: FC<{ user: AdminUserRow }> = ({ user: u }) => (
  <div
    class="l-cluster"
    style="gap: var(--flex-space-xs); align-items: center;"
  >
    {u.avatarUrl && (
      <img
        src={u.avatarUrl}
        alt=""
        width="24"
        height="24"
        style="border-radius: 50%;"
      />
    )}
    <span>
      {u.name} (@{u.login})
    </span>
  </div>
)

const EmailFlags: FC<{ email: AdminEmailView }> = ({ email }) => (
  <>
    {email.primary && <span class="flex-tag">Primary</span>}
    <span class="flex-tag">{email.verified ? 'Verified' : 'Unverified'}</span>
  </>
)

/** Contact email up front; everything else in a collapsible block. */
const ContactDetails: FC<{ user: AdminUserRow }> = ({ user: u }) => (
  <div class="admin-user">
    <p class="admin-user__contact text-sm">
      {u.contactEmail ? (
        <a href={`mailto:${u.contactEmail.address}`}>
          {u.contactEmail.address}
        </a>
      ) : (
        <span class="text-muted">No verified email</span>
      )}
    </p>
    <details class="admin-user__details text-sm">
      <summary>Details for @{u.login}</summary>
      <dl class="admin-user__fields">
        {u.contactEmail && (
          <>
            <dt>Contact email</dt>
            <dd>
              {u.contactEmail.address} <EmailFlags email={u.contactEmail} />
            </dd>
          </>
        )}
        {u.otherEmails.length > 0 && (
          <>
            <dt>Other emails</dt>
            <dd>
              <ul class="admin-user__emails">
                {u.otherEmails.map((e) => (
                  <li>
                    {e.address} <EmailFlags email={e} />
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {u.bio && (
          <>
            <dt>Bio</dt>
            <dd>{u.bio}</dd>
          </>
        )}
        {u.publicEmail && (
          <>
            <dt>Public email</dt>
            <dd>
              {u.publicEmail.href ? (
                <a href={u.publicEmail.href} rel="noopener noreferrer nofollow">
                  {u.publicEmail.label}
                </a>
              ) : (
                u.publicEmail.label
              )}
            </dd>
          </>
        )}
        {u.socialHandle && (
          <>
            <dt>X / Twitter</dt>
            <dd>
              {u.socialHandle.href ? (
                <a
                  href={u.socialHandle.href}
                  rel="noopener noreferrer nofollow"
                >
                  {u.socialHandle.label}
                </a>
              ) : (
                u.socialHandle.label
              )}
            </dd>
          </>
        )}
        {u.company && (
          <>
            <dt>Company</dt>
            <dd>{u.company}</dd>
          </>
        )}
        {u.location && (
          <>
            <dt>Location</dt>
            <dd>{u.location}</dd>
          </>
        )}
        {u.blog && (
          <>
            <dt>Website</dt>
            <dd>
              {u.blog.href ? (
                <a href={u.blog.href} rel="noopener noreferrer nofollow">
                  {u.blog.label}
                </a>
              ) : (
                u.blog.label
              )}
            </dd>
          </>
        )}
        <dt>GitHub</dt>
        <dd>
          <a href={u.profileUrl} rel="noopener noreferrer">
            GitHub profile for @{u.login}
          </a>
        </dd>
        {u.githubCreatedDate && (
          <>
            <dt>Account created</dt>
            <dd>{u.githubCreatedDate}</dd>
          </>
        )}
        <dt>Note</dt>
        <dd class="admin-user__note">
          {u.note ?? <span class="text-muted">No note</span>}
        </dd>
      </dl>
    </details>
  </div>
)

const ApprovalEmailLine: FC<{ status: ApprovalEmailStatus }> = ({ status }) =>
  status === null ? null : (
    <p class="text-muted text-sm">
      {status.sent
        ? `Approval email sent ${status.date}`
        : `Approval email not sent: ${status.reason}`}
    </p>
  )

export const AdminUsersPage: FC<{
  pending: AdminUserRow[]
  approved: Array<AdminUserRow & AdminEngagement>
  revoked: AdminUserRow[]
}> = ({ pending, approved, revoked }) => (
  <div class="l-stack" data-space="lg">
    <h1>User Management</h1>

    <section class="l-stack">
      <h2>Pending Requests ({pending.length})</h2>
      {pending.length === 0 ? (
        <p class="text-muted">No pending requests.</p>
      ) : (
        <table class="flex-table">
          <thead>
            <tr>
              <th scope="col">User</th>
              <th scope="col">Requested</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {pending.map((u) => (
              <tr>
                <td>
                  <UserIdentity user={u} />
                  <ContactDetails user={u} />
                </td>
                <td>{u.requestedDate ?? '\u2014'}</td>
                <td>
                  <div class="l-cluster" style="gap: var(--flex-space-xs);">
                    <form
                      method="post"
                      action={resolveUrl('/admin/users/approve')}
                    >
                      <input type="hidden" name="login" value={u.login} />
                      <button type="submit" class="flex-button flex-button--sm">
                        Approve
                      </button>
                    </form>
                    <form
                      method="post"
                      action={resolveUrl('/admin/users/deny')}
                    >
                      <input type="hidden" name="login" value={u.login} />
                      <button
                        type="submit"
                        class="flex-button flex-button--sm flex-button--outline"
                      >
                        Deny
                      </button>
                    </form>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>

    <section class="l-stack">
      <h2>Approved Users ({approved.length})</h2>
      {approved.length === 0 ? (
        <p class="text-muted">No approved users.</p>
      ) : (
        <ScrollableTable>
          <table class="flex-table">
            <thead>
              <tr>
                <th scope="col">User</th>
                <th scope="col">Source</th>
                <th scope="col">Last sign-in</th>
                <th scope="col">Last active</th>
                <th scope="col">Projects</th>
                <th scope="col">AI usage</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {approved.map((u) => (
                <tr>
                  <td>
                    <UserIdentity user={u} />
                    {u.notYetReturned && (
                      <NotYetReturnedBadge decidedAt={u.decidedAt} />
                    )}
                    <ApprovalEmailLine status={u.approvalEmail} />
                    <ContactDetails user={u} />
                  </td>
                  <td>{u.source}</td>
                  <td>
                    <Timestamp at={u.lastSignInAt} />
                  </td>
                  <td>
                    <Timestamp at={u.lastActiveAt} />
                  </td>
                  <td data-projects={String(u.projectCount)}>
                    {u.projectCount}
                  </td>
                  <td>
                    <AiUsage calls={u.aiCalls} cost={u.aiCost} />
                  </td>
                  <td>
                    {u.source === 'env' ? (
                      <em class="text-muted">env-managed</em>
                    ) : (
                      <form
                        method="post"
                        action={resolveUrl('/admin/users/revoke')}
                      >
                        <input type="hidden" name="login" value={u.login} />
                        <button
                          type="submit"
                          class="flex-button flex-button--sm flex-button--outline"
                        >
                          Revoke
                        </button>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableTable>
      )}
    </section>

    <section class="l-stack">
      <h2>Add User</h2>
      <form
        method="post"
        action={resolveUrl('/admin/users/add')}
        class="l-cluster"
        style="gap: var(--flex-space-sm);"
      >
        <input
          type="text"
          name="login"
          placeholder="GitHub username"
          required
          class="flex-input"
        />
        <button type="submit" class="flex-button">
          Add
        </button>
      </form>
    </section>

    {revoked.length > 0 && (
      <section class="l-stack">
        <h2>Revoked ({revoked.length})</h2>
        <table class="flex-table">
          <thead>
            <tr>
              <th scope="col">User</th>
              <th scope="col">Revoked by</th>
            </tr>
          </thead>
          <tbody>
            {revoked.map((u) => (
              <tr>
                <td>
                  <UserIdentity user={u} />
                </td>
                <td>{u.decidedBy ?? '\u2014'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    )}
  </div>
)
