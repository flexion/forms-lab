import type { FC } from 'hono/jsx'
import type { SessionUser } from '../../../../services/auth'
import { resolveUrl } from '../../../../shared/base-path'

/** The optional, casual note a requester leaves with their request. */
export const RequestNoteField: FC<{ value?: string | null }> = ({ value }) => (
  <div class="l-stack" style="--stack-space: var(--flex-space-xs)">
    <label class="flex-label" for="request-access-note">
      Tell us a little about yourself
      <span class="flex-label__optional"> (optional)</span>
    </label>
    <span class="flex-hint" id="request-access-note-hint">
      Where you work, who sent you our way, what you'd like to try — whatever
      helps us say yes faster.
    </span>
    <textarea
      class="flex-textarea"
      id="request-access-note"
      name="note"
      rows={4}
      maxlength={1000}
      aria-describedby="request-access-note-hint"
    >
      {value ?? ''}
    </textarea>
  </div>
)

export const RequestAccessPage: FC<{ user: SessionUser | null }> = ({
  user,
}) => (
  <div
    class="l-stack"
    data-space="lg"
    style="max-width: 40rem; margin: 0 auto; padding: var(--flex-space-2xl) var(--flex-space-lg);"
  >
    <h1>Request Access to Forms Lab</h1>
    {user && (
      <p>
        Signed in as <strong>@{user.login}</strong>
      </p>
    )}
    <p>
      You don't currently have access to Forms Lab. Click below to request
      access from an administrator.
    </p>
    <form
      class="l-stack"
      method="post"
      action={resolveUrl('/auth/request-access')}
    >
      <RequestNoteField />
      <div>
        <button type="submit" class="flex-button">
          Request Access
        </button>
      </div>
    </form>
  </div>
)

/** What a signed-in, pending requester sees about their own request. */
export interface PendingRequestView {
  /** Formatted submission date (UTC), or null if unknown. */
  submittedDate: string | null
  /** Where the approval email will go, or null if we have no verified address. */
  contactEmail: string | null
  note: string | null
}

export const AccessPendingPage: FC<{
  request: PendingRequestView | null
  updated: boolean
}> = ({ request, updated }) => (
  <div
    class="l-stack"
    data-space="lg"
    style="max-width: 40rem; margin: 0 auto; padding: var(--flex-space-2xl) var(--flex-space-lg);"
  >
    <h1>Access Request Pending</h1>
    {updated && (
      <div class="flex-alert" data-variant="success" data-slim role="status">
        <p class="flex-alert__text">Your request has been updated. Thanks!</p>
      </div>
    )}
    {request ? (
      <>
        <p>
          Thanks — your request is in
          {request.submittedDate && <> (sent {request.submittedDate})</>}, and
          an administrator will take a look soon.
        </p>
        {request.contactEmail ? (
          <p>
            We'll email you at <strong>{request.contactEmail}</strong> as soon
            as you're approved.
          </p>
        ) : (
          <p>
            We'd like to email you when you're approved, but we don't have a
            verified email address for you yet. If you add and verify an email
            in your{' '}
            <a href="https://github.com/settings/emails">
              GitHub email settings
            </a>{' '}
            and sign in again, we'll be able to let you know.
          </p>
        )}
        <form
          class="l-stack"
          method="post"
          action={resolveUrl('/auth/request-access')}
        >
          <RequestNoteField value={request.note} />
          <div>
            <button type="submit" class="flex-button">
              Update my request
            </button>
          </div>
        </form>
      </>
    ) : (
      <p>Your request is being reviewed. You'll be notified when approved.</p>
    )}
    <p>
      <a href={resolveUrl('/')}>Back to home</a>
    </p>
  </div>
)

export const AccessDeniedPage: FC = () => (
  <div
    class="l-stack"
    data-space="lg"
    style="max-width: 40rem; margin: 0 auto; padding: var(--flex-space-2xl) var(--flex-space-lg);"
  >
    <h1>Access Denied</h1>
    <p>
      Your access has been revoked. Contact an administrator for assistance.
    </p>
    <p>
      <a href={resolveUrl('/')}>Back to home</a>
    </p>
  </div>
)
