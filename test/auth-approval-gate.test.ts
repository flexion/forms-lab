/**
 * Regression: a valid session cookie is not authorization.
 *
 * The request-access flow issues a temporary session to unapproved
 * GitHub users, and revoked users may still hold old cookies. Routes that
 * only check `c.get('user')` presence (fork, compare comments, the
 * project-scoped forms router) must treat such sessions as signed out.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { sessionReader } from '../src/entrypoints/app/middleware/auth'
import { createFormRouter } from '../src/entrypoints/app/routes/forms/index'
import { createCompareRoutes } from '../src/entrypoints/app/routes/owner/compare/index'
import { createOwnerRoutes } from '../src/entrypoints/app/routes/owner/index'
import {
  type AccessStore,
  COOKIE_NAME,
  createAccessStore,
  createUserStore,
  encryptSession,
  type SessionUser,
} from '../src/services/auth'
import { createReviewService } from '../src/services/forms'
import { InMemoryFormSessionGateway } from '../src/services/forms/session'
import { InMemorySubmissionGateway } from '../src/services/forms/submission'
import {
  createFormProjectRepo,
  createProjectService,
  type FormProjectRepo,
  type ProjectService,
} from '../src/services/projects'
import { createProjectStore } from '../src/services/storage'
import { StrategyRegistry } from '../src/shared/strategy-registry'
import type { ExtractionResult, ProjectIndex } from '../src/types/models'
import { testDataSpec, testFormSpec } from './forms/fixtures'

const SECRET = 'test-secret-key-32-bytes-long!'

const stubResult: ExtractionResult = {
  spec: {
    id: 'spec-1',
    title: 'Test Form',
    description: 'A test form',
    groups: [
      {
        id: 'g1',
        title: 'Personal Info',
        requirements: [
          {
            id: 'f1',
            fieldName: 'firstName',
            label: 'First name',
            fieldType: 'text',
            required: true,
          },
        ],
      },
    ],
  },
  formSpec: {
    id: 'f1',
    specId: 'spec-1',
    title: 'Test Form',
    pages: [
      {
        id: 'page-1',
        title: 'Personal Information',
        groups: ['g1'],
        deliveryMode: 'conversational',
      },
    ],
    createdAt: '2026-04-14',
    updatedAt: '2026-04-14',
  },
  confidence: [{ fieldId: 'f1', confidence: 0.95 }],
  fieldMapping: {},
}

const owner: SessionUser = {
  login: 'danielnaab',
  name: 'Daniel',
  avatarUrl: '',
}

let repoBasePath: string
let repo: FormProjectRepo
let savedAllowedUsers: string | undefined

beforeEach(() => {
  repoBasePath = mkdtempSync(join(tmpdir(), 'auth-gate-test-'))
  repo = createFormProjectRepo(repoBasePath)
  process.env.SESSION_SECRET = SECRET
  savedAllowedUsers = process.env.ALLOWED_USERS
  process.env.ALLOWED_USERS = 'danielnaab'
})

afterEach(() => {
  rmSync(repoBasePath, { recursive: true, force: true })
  if (savedAllowedUsers === undefined) delete process.env.ALLOWED_USERS
  else process.env.ALLOWED_USERS = savedAllowedUsers
})

/** Mirrors the server wiring for the routes under test. */
function buildApp() {
  const accessStore = createAccessStore(':memory:')
  const projectStore = createProjectStore(':memory:')
  const userStore = createUserStore(':memory:')
  const service = createProjectService(projectStore, repo, {
    resolveExtractor: () => ({ extract: async () => stubResult }),
    resolveVariant: () => ({ variantId: 'sonnet', modelId: 'test-model' }),
  })
  const specs = { dataSpec: testDataSpec, formSpec: testFormSpec, sha: 'abc' }

  const app = new Hono()
  app.use('*', sessionReader(accessStore))
  // Project-scoped forms router is mounted without an accessStore in
  // server.tsx — the session reader alone must keep requesters out.
  app.route(
    '/:owner/:slug/forms',
    createFormRouter({
      sessionGateway: new InMemoryFormSessionGateway(),
      submissionGateway: new InMemorySubmissionGateway(),
      getSpecs: async () => specs,
      listSpecs: async () => [specs],
      resolveOwnerSlug: (c) => ({
        owner: c.req.param('owner') ?? '',
        slug: c.req.param('slug') ?? '',
      }),
      getSpecsByProject: async () => specs,
    }),
  )
  app.route('/', createCompareRoutes(service, createReviewService(repo)))
  app.route(
    '/',
    createOwnerRoutes(service, userStore, new StrategyRegistry<unknown>()),
  )
  return { app, accessStore, projectStore, service }
}

async function createReadyProject(
  service: ProjectService,
  projectStore: ReturnType<typeof createProjectStore>,
): Promise<ProjectIndex> {
  const project = await service.createProject(
    'Test Form',
    Buffer.from('%PDF-1.4 sample'),
    owner,
  )
  const start = Date.now()
  while (projectStore.get(project.id)?.status !== 'ready') {
    if (Date.now() - start > 2000) throw new Error('extraction timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
  await repo.mergeBranch(project.slug, 'import', 'main')
  return projectStore.get(project.id) as ProjectIndex
}

async function cookieFor(login: string): Promise<string> {
  const session = await encryptSession(
    { login, name: login, avatarUrl: '' },
    SECRET,
  )
  return `${COOKIE_NAME}=${session}`
}

type Setup = (store: AccessStore, login: string) => void

const unapproved: [string, Setup][] = [
  ['pending requester', (s, l) => s.requestAccess(l)],
  [
    'revoked user',
    (s, l) => {
      s.setApproved(l, 'admin')
      s.revoke(l, 'danielnaab')
    },
  ],
  ['user with no access entry', () => {}],
]

function expectSignInRedirect(res: Response) {
  expect(res.status).toBe(302)
  expect(res.headers.get('Location')).toContain('/auth/signin')
}

describe('unapproved sessions are treated as signed out', () => {
  for (const [label, setup] of unapproved) {
    describe(label, () => {
      it('cannot fork a project', async () => {
        const { app, accessStore, projectStore, service } = buildApp()
        const project = await createReadyProject(service, projectStore)
        setup(accessStore, 'mallory')

        const res = await app.request(`/danielnaab/${project.slug}/fork`, {
          method: 'POST',
          headers: { Cookie: await cookieFor('mallory') },
          redirect: 'manual',
        })
        expectSignInRedirect(res)
        expect(service.listUserProjects('mallory')).toHaveLength(0)
      })

      it('cannot comment on a compare view', async () => {
        const { app, accessStore, projectStore, service } = buildApp()
        const project = await createReadyProject(service, projectStore)
        setup(accessStore, 'mallory')

        const res = await app.request(
          `/danielnaab/${project.slug}/compare/main...main/comments`,
          {
            method: 'POST',
            headers: {
              Cookie: await cookieFor('mallory'),
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: 'body=hello',
            redirect: 'manual',
          },
        )
        expectSignInRedirect(res)
      })

      it('cannot use project-scoped form routes', async () => {
        const { app, accessStore } = buildApp()
        setup(accessStore, 'mallory')

        const landing = await app.request('/acme/my-form/forms', {
          headers: { Cookie: await cookieFor('mallory') },
          redirect: 'manual',
        })
        expectSignInRedirect(landing)

        const start = await app.request('/acme/my-form/forms/sessions', {
          method: 'POST',
          headers: { Cookie: await cookieFor('mallory') },
          redirect: 'manual',
        })
        expectSignInRedirect(start)
      })
    })
  }
})

describe('approved sessions still work', () => {
  it('can fork a project', async () => {
    const { app, accessStore, projectStore, service } = buildApp()
    const project = await createReadyProject(service, projectStore)
    accessStore.requestAccess('maya')
    accessStore.approve('maya', 'danielnaab')

    const res = await app.request(`/danielnaab/${project.slug}/fork`, {
      method: 'POST',
      headers: { Cookie: await cookieFor('maya') },
      redirect: 'manual',
    })
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toContain('/maya/')
  })

  it('can comment on a compare view', async () => {
    const { app, accessStore, projectStore, service } = buildApp()
    const project = await createReadyProject(service, projectStore)
    accessStore.setApproved('maya', 'domain')

    const res = await app.request(
      `/danielnaab/${project.slug}/compare/main...main/comments`,
      {
        method: 'POST',
        headers: {
          Cookie: await cookieFor('maya'),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'body=hello',
        redirect: 'manual',
      },
    )
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toContain('#comments')
  })

  it('can use project-scoped form routes', async () => {
    const { app, accessStore } = buildApp()
    accessStore.setApproved('maya', 'admin')

    const res = await app.request('/acme/my-form/forms', {
      headers: { Cookie: await cookieFor('maya') },
    })
    expect(res.status).toBe(200)
  })

  it('treats an ALLOWED_USERS login without an access row as approved', async () => {
    const { app } = buildApp()
    const res = await app.request('/acme/my-form/forms', {
      headers: { Cookie: await cookieFor('danielnaab') },
    })
    expect(res.status).toBe(200)
  })
})
