// Public interface for the email service (outbound mail to users).
// External imports (other services, entrypoints, design-system) MUST come
// through this file. Enforced by test/architecture/dependency-rule.test.ts.

export { renderAccessApprovedEmail } from './access-approved-email'
export { createEmailSenderFromEnv } from './from-env'
export { createLoggingEmailSender } from './logging-sender'
export { createSesEmailSender } from './ses-sender'
export type { EmailMessage, EmailResult, EmailSender } from './types'
