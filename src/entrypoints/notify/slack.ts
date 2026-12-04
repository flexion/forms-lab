import type { NotifyEvent } from '../../services/notifications'

const STATUS_COLORS: Record<string, string> = {
  success: '#2eb886',
  failure: '#dc3545',
  info: '#6c757d',
}

/**
 * Escape text for Slack mrkdwn. Slack treats `<...>` as control sequences
 * (`<!channel>`, `<@user>`, `<url|label>`), so user-controlled text must
 * have `&`, `<` and `>` replaced by their HTML entities.
 * https://api.slack.com/reference/surfaces/formatting#escaping
 */
export function escapeSlackText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function formatSlackMessage(event: NotifyEvent): object {
  const title = escapeSlackText(event.title)
  // The url is built by our services, not users; it is the link target.
  const titleText = event.url
    ? `*[${event.type}]* <${event.url}|${title}>`
    : `*[${event.type}]* ${title}`

  const blocks: object[] = [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: titleText,
      },
    },
  ]

  if (event.details) {
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: escapeSlackText(event.details),
        },
      ],
    })
  }

  blocks.push({
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text: event.timestamp ?? new Date().toISOString(),
      },
    ],
  })

  return {
    attachments: [
      {
        color: STATUS_COLORS[event.status] ?? STATUS_COLORS.info,
        fallback: event.title,
        blocks,
      },
    ],
  }
}

export async function postToSlack(
  webhookUrl: string,
  event: NotifyEvent,
): Promise<{ ok: boolean; error?: string }> {
  const payload = formatSlackMessage(event)

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })

    if (!response.ok) {
      return {
        ok: false,
        error: `Slack responded with ${response.status}: ${await response.text()}`,
      }
    }

    return { ok: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, error: message }
  }
}
