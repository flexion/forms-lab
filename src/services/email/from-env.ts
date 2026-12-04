import { createLoggingEmailSender } from './logging-sender'
import { createSesEmailSender } from './ses-sender'
import type { EmailSender } from './types'

const DEFAULT_REGION = 'us-east-1'

/**
 * `EMAIL_FROM` set → SES sender in `AWS_REGION`; otherwise the logging
 * sender. Unconfigured email is a normal state (dev, tests, branch apps).
 */
export function createEmailSenderFromEnv(
  env: Record<string, string | undefined> = process.env,
): EmailSender {
  const from = env.EMAIL_FROM?.trim()
  if (!from) return createLoggingEmailSender()
  return createSesEmailSender({
    from,
    region: env.AWS_REGION?.trim() || DEFAULT_REGION,
  })
}
