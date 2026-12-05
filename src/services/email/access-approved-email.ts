import type { EmailMessage } from './types'

export interface AccessApprovedEmailInput {
  /** Display name; falls back to `login` when blank. */
  name: string
  login: string
  deploymentUrl: string
  deploymentName: string
}

/** Fixed template sent when an admin approves an access request. */
export function renderAccessApprovedEmail(
  input: AccessApprovedEmailInput,
): Omit<EmailMessage, 'to'> {
  const name = input.name.trim() || input.login
  const subject = "You're in: Forms Lab access approved"

  const text = [
    `Hi ${name},`,
    '',
    `Good news: your request for access to Forms Lab has been approved. You can sign in to the ${input.deploymentName} deployment now:`,
    '',
    input.deploymentUrl,
    '',
    'Sign in with the same GitHub account you used to request access.',
    '',
    'Thanks for trying it out!',
    'The Forms Lab team',
    '',
  ].join('\n')

  const e = escapeHtml
  const html = `<!DOCTYPE html>
<html>
<body style="font-family: sans-serif; line-height: 1.5;">
<p>Hi ${e(name)},</p>
<p>Good news: your request for access to Forms Lab has been approved. You can sign in to the <strong>${e(input.deploymentName)}</strong> deployment now:</p>
<p><a href="${e(input.deploymentUrl)}">${e(input.deploymentUrl)}</a></p>
<p>Sign in with the same GitHub account you used to request access.</p>
<p>Thanks for trying it out!<br>The Forms Lab team</p>
</body>
</html>
`

  return { subject, text, html }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
