import { Hono } from 'hono'
import { Layout } from '../../../../design-system/components/flex-layout'
import type { ActivityStore } from '../../../../services/activity'
import type { AccessStore, UserStore } from '../../../../services/auth'
import { contactEmail } from '../../../../services/auth'
import type { EmailSender } from '../../../../services/email'
import { renderAccessApprovedEmail } from '../../../../services/email'
import type { ProjectStore } from '../../../../services/storage'
import { getDeploymentName, resolveUrl } from '../../../../shared/base-path'
import { getExternalOrigin } from '../../../../shared/external-origin'
import { requireAdmin } from '../../middleware/auth'
import { type AdminEngagement, AdminUsersPage } from './components'
import { engagementOf } from './engagement'
import { toAdminUserRow } from './view-model'

/** Read-only sources for the per-user engagement columns. */
export interface EngagementSources {
  projectStore: Pick<ProjectStore, 'list'>
  activityStore: Pick<ActivityStore, 'summarize'>
}

const NO_EMAIL_ERROR = 'no verified email on file'

export function createAdminRoutes(
  accessStore: AccessStore,
  userStore: UserStore,
  emailSender: EmailSender,
  sources: EngagementSources,
): Hono {
  const admin = new Hono()

  /**
   * Tell a newly approved user they're in. Never throws and never blocks
   * approval; the outcome is recorded on the access entry for the admin page.
   * The recipient is always the stored verified address, never form input.
   */
  async function sendApprovalEmail(login: string, origin: string) {
    const profile = userStore.get(login)
    const to = profile ? contactEmail(profile) : null
    if (!profile || !to) {
      accessStore.recordApprovalEmail(login, { error: NO_EMAIL_ERROR })
      return
    }
    const message = renderAccessApprovedEmail({
      name: profile.name,
      login,
      deploymentUrl: `${origin}${resolveUrl('/')}`,
      deploymentName: getDeploymentName(),
    })
    const result = await emailSender.send({ to, ...message })
    accessStore.recordApprovalEmail(
      login,
      result.ok
        ? { sentAt: Math.floor(Date.now() / 1000) }
        : { error: result.error },
    )
  }

  // All admin routes require admin
  admin.use('*', requireAdmin())

  // GET /admin/users — admin dashboard
  admin.get('/users', (c) => {
    const pending = accessStore.listByStatus('pending')
    const approved = accessStore.listByStatus('approved')
    const revoked = accessStore.listByStatus('revoked')

    const enriched = (entries: typeof pending) =>
      entries.map((entry) => toAdminUserRow(entry, userStore.get(entry.login)))

    // All-time usage, one pass over this deployment's activity log.
    const usage = new Map(
      sources.activityStore
        .summarize({ from: 0, to: Math.floor(Date.now() / 1000) })
        .byUser.map((u) => [u.userId, u]),
    )

    const engagement = (entry: (typeof approved)[number]): AdminEngagement => {
      // users.updated_at is only written by the sign-in upsert.
      const lastSignInAt = userStore.get(entry.login)?.updatedAt ?? null
      const userUsage = usage.get(entry.login)
      return {
        decidedAt: entry.decidedAt,
        lastSignInAt,
        ...engagementOf(entry, {
          lastSeenAt: entry.lastSeenAt,
          lastSignInAt,
          lastActivityAt: userUsage?.lastEventAt ?? null,
        }),
        projectCount: sources.projectStore.list(entry.login).length,
        aiCalls: userUsage?.llmCalls ?? 0,
        aiCost: userUsage?.cost ?? 0,
      }
    }

    const pendingUsers = enriched(pending)
    const approvedUsers = approved.map((entry) => ({
      ...toAdminUserRow(entry, userStore.get(entry.login)),
      ...engagement(entry),
    }))
    const revokedUsers = enriched(revoked)

    return c.html(
      <Layout currentSection="admin" user={c.get('user')}>
        <AdminUsersPage
          pending={pendingUsers}
          approved={approvedUsers}
          revoked={revokedUsers}
        />
      </Layout>,
    )
  })

  // POST /admin/users/approve
  admin.post('/users/approve', async (c) => {
    const body = await c.req.parseBody()
    const login = String(body.login ?? '').trim()
    const user = c.get('user')
    if (login && user) {
      // Only email people whose request this approval actually grants:
      // unknown logins and already-approved users get nothing.
      const before = accessStore.get(login)
      accessStore.approve(login, user.login)
      if (before && before.status !== 'approved') {
        await sendApprovalEmail(login, getExternalOrigin(c.req))
      }
    }
    return c.redirect(resolveUrl('/admin/users'))
  })

  // POST /admin/users/deny
  admin.post('/users/deny', async (c) => {
    const body = await c.req.parseBody()
    const login = String(body.login ?? '').trim()
    const user = c.get('user')
    if (login && user) {
      accessStore.deny(login, user.login)
    }
    return c.redirect(resolveUrl('/admin/users'))
  })

  // POST /admin/users/revoke
  admin.post('/users/revoke', async (c) => {
    const body = await c.req.parseBody()
    const login = String(body.login ?? '').trim()
    const user = c.get('user')
    if (login && user) {
      accessStore.revoke(login, user.login)
    }
    return c.redirect(resolveUrl('/admin/users'))
  })

  // POST /admin/users/add
  admin.post('/users/add', async (c) => {
    const body = await c.req.parseBody()
    const login = String(body.login ?? '').trim()
    if (login) {
      accessStore.setApproved(login, 'admin')
    }
    return c.redirect(resolveUrl('/admin/users'))
  })

  return admin
}
