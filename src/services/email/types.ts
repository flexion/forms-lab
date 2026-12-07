/** One outbound email to one recipient. `text` and `html` carry the same content. */
export interface EmailMessage {
  to: string
  subject: string
  text: string
  html: string
}

/** Outcome of a send. Senders never throw; failures carry a short reason. */
export type EmailResult = { ok: true } | { ok: false; error: string }

export interface EmailSender {
  /** False when the app has no way to deliver mail (dev, tests, branch deployments). */
  readonly configured: boolean
  send(message: EmailMessage): Promise<EmailResult>
}
