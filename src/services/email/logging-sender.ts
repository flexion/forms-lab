import type { EmailMessage, EmailResult, EmailSender } from './types'

/**
 * Stand-in used when email isn't configured. Sends nothing and says so.
 * Logs recipient and subject only — never the body.
 */
export function createLoggingEmailSender(): EmailSender {
  return {
    configured: false,
    async send(message: EmailMessage): Promise<EmailResult> {
      console.log(
        `[email] not configured; would have sent "${message.subject}" to ${message.to}`,
      )
      return { ok: false, error: 'email not configured' }
    },
  }
}
