// Public interface for the auth service.
// External imports (other services, entrypoints, design-system) MUST come
// through this file. Enforced by test/architecture/dependency-rule.test.ts.

export type { UserEmail, UserProfile } from '../../types/models'
export type {
  AccessEntry,
  AccessSource,
  AccessStatus,
  AccessStore,
} from './access-store'
export { createAccessStore, LAST_SEEN_THROTTLE_SECONDS } from './access-store'
export {
  checkOrgMembership,
  checkRepoPermission,
  exchangeCodeForToken,
  fetchUserEmails,
  fetchUserProfile,
  type GitHubEmail,
  type GitHubUser,
  hasAllowedEmailDomain,
} from './github-oauth'
export {
  COOKIE_MAX_AGE,
  COOKIE_NAME,
  decryptSession,
  encryptSession,
} from './session'
export type { SessionUser } from './types'
export type { UserStore } from './user-store'
export { contactEmail, createUserStore } from './user-store'
