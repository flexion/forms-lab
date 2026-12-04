import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import {
  createEmailSenderFromEnv,
  createLoggingEmailSender,
  createSesEmailSender,
  type EmailMessage,
} from '../../../src/services/email'

const message: EmailMessage = {
  to: 'ada@example.com',
  subject: 'Hello',
  text: 'SECRET-BODY-TEXT',
  html: '<p>SECRET-BODY-HTML</p>',
}

describe('createLoggingEmailSender', () => {
  let logSpy: ReturnType<typeof spyOn>

  beforeEach(() => {
    logSpy = spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    logSpy.mockRestore()
  })

  it('is not configured', () => {
    expect(createLoggingEmailSender().configured).toBe(false)
  })

  it('reports email not configured and sends nothing', async () => {
    const result = await createLoggingEmailSender().send(message)
    expect(result).toEqual({ ok: false, error: 'email not configured' })
  })

  it('logs recipient and subject but not the body', async () => {
    await createLoggingEmailSender().send(message)
    const logged = logSpy.mock.calls
      .map((c: unknown[]) => c.join(' '))
      .join('\n')
    expect(logged).toContain('ada@example.com')
    expect(logged).toContain('Hello')
    expect(logged).not.toContain('SECRET-BODY')
  })
})

interface SentCommand {
  input: {
    FromEmailAddress?: string
    Destination?: { ToAddresses?: string[] }
    Content?: {
      Simple?: {
        Subject?: { Data?: string; Charset?: string }
        Body?: {
          Text?: { Data?: string; Charset?: string }
          Html?: { Data?: string; Charset?: string }
        }
      }
    }
  }
}

function fakeClient(behavior: () => Promise<unknown>) {
  const sent: SentCommand[] = []
  return {
    sent,
    client: {
      send: async (command: SentCommand) => {
        sent.push(command)
        return behavior()
      },
    },
  }
}

describe('createSesEmailSender', () => {
  it('is configured', () => {
    const { client } = fakeClient(async () => ({}))
    const sender = createSesEmailSender({
      from: 'Forms Lab <noreply@example.com>',
      region: 'us-east-1',
      client,
    })
    expect(sender.configured).toBe(true)
  })

  it('sends a SendEmail command with From, To, Subject and both bodies', async () => {
    const { client, sent } = fakeClient(async () => ({ MessageId: 'm-1' }))
    const sender = createSesEmailSender({
      from: 'Forms Lab <noreply@example.com>',
      region: 'us-east-1',
      client,
    })

    const result = await sender.send(message)

    expect(result).toEqual({ ok: true })
    expect(sent).toHaveLength(1)
    const input = sent[0].input
    expect(input.FromEmailAddress).toBe('Forms Lab <noreply@example.com>')
    expect(input.Destination?.ToAddresses).toEqual(['ada@example.com'])
    expect(input.Content?.Simple?.Subject?.Data).toBe('Hello')
    expect(input.Content?.Simple?.Body?.Text?.Data).toBe('SECRET-BODY-TEXT')
    expect(input.Content?.Simple?.Body?.Html?.Data).toBe(
      '<p>SECRET-BODY-HTML</p>',
    )
  })

  it('maps client errors to a short error result instead of throwing', async () => {
    const err = Object.assign(
      new Error('Email address is not verified. ada@example.com'),
      { name: 'MessageRejected' },
    )
    const { client } = fakeClient(async () => {
      throw err
    })
    const sender = createSesEmailSender({
      from: 'noreply@example.com',
      region: 'us-east-1',
      client,
    })

    const result = await sender.send(message)

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toContain('MessageRejected')
      expect(result.error).toContain('not verified')
    }
  })

  it('handles non-Error throws and truncates long messages', async () => {
    const { client: c1 } = fakeClient(async () => {
      throw 'boom'
    })
    const r1 = await createSesEmailSender({
      from: 'a@b.c',
      region: 'us-east-1',
      client: c1,
    }).send(message)
    expect(r1).toEqual({ ok: false, error: 'boom' })

    const { client: c2 } = fakeClient(async () => {
      throw new Error('x'.repeat(1000))
    })
    const r2 = await createSesEmailSender({
      from: 'a@b.c',
      region: 'us-east-1',
      client: c2,
    }).send(message)
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.error.length).toBeLessThanOrEqual(200)
  })
})

describe('createEmailSenderFromEnv', () => {
  it('returns an SES sender when EMAIL_FROM is set', () => {
    const sender = createEmailSenderFromEnv({
      EMAIL_FROM: 'Forms Lab <noreply@example.com>',
      AWS_REGION: 'us-east-1',
    })
    expect(sender.configured).toBe(true)
  })

  it('returns the logging sender when EMAIL_FROM is unset or blank', () => {
    expect(createEmailSenderFromEnv({}).configured).toBe(false)
    expect(createEmailSenderFromEnv({ EMAIL_FROM: '  ' }).configured).toBe(
      false,
    )
  })
})
