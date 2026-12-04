// The only file that imports the AWS SES SDK (isolated dependency — see
// catalog/architecture/software-architecture.md, "Dependencies and externalities").
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2'
import type { EmailMessage, EmailResult, EmailSender } from './types'

const MAX_ERROR_LENGTH = 200

/**
 * The slice of SESv2Client this sender uses. Injectable so tests never touch
 * the network; production builds a real client lazily on first send.
 */
export interface SesSendClient {
  send(command: SendEmailCommand): Promise<unknown>
}

export interface SesEmailSenderOptions {
  /** RFC 5322 From value, e.g. `Forms Lab <noreply@example.com>`. */
  from: string
  region: string
  client?: SesSendClient
}

/**
 * Sends mail through Amazon SES v2. Credentials come from the default AWS
 * provider chain (the EC2 instance role in production).
 */
export function createSesEmailSender(opts: SesEmailSenderOptions): EmailSender {
  let client = opts.client
  return {
    configured: true,
    async send(message: EmailMessage): Promise<EmailResult> {
      try {
        client ??= new SESv2Client({ region: opts.region })
        await client.send(
          new SendEmailCommand({
            FromEmailAddress: opts.from,
            Destination: { ToAddresses: [message.to] },
            Content: {
              Simple: {
                Subject: { Data: message.subject, Charset: 'UTF-8' },
                Body: {
                  Text: { Data: message.text, Charset: 'UTF-8' },
                  Html: { Data: message.html, Charset: 'UTF-8' },
                },
              },
            },
          }),
        )
        return { ok: true }
      } catch (err) {
        return { ok: false, error: shortError(err) }
      }
    },
  }
}

function shortError(err: unknown): string {
  let text: string
  if (err instanceof Error) {
    text =
      err.name && err.name !== 'Error'
        ? `${err.name}: ${err.message}`
        : err.message
  } else {
    text = String(err)
  }
  text = text.trim() || 'unknown error'
  return text.length > MAX_ERROR_LENGTH
    ? `${text.slice(0, MAX_ERROR_LENGTH - 1)}…`
    : text
}
