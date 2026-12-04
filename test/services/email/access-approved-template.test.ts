import { describe, expect, it } from 'bun:test'
import { renderAccessApprovedEmail } from '../../../src/services/email'

const input = {
  name: 'Ada Lovelace',
  login: 'ada',
  deploymentUrl: 'https://forms.labs.flexion.us/main/',
  deploymentName: 'main',
}

describe('renderAccessApprovedEmail', () => {
  it('has a subject naming Forms Lab', () => {
    const msg = renderAccessApprovedEmail(input)
    expect(msg.subject).toContain('Forms Lab')
  })

  it('greets by name and links the deployment in text and HTML', () => {
    const msg = renderAccessApprovedEmail(input)
    expect(msg.text).toContain('Hi Ada Lovelace')
    expect(msg.text).toContain('https://forms.labs.flexion.us/main/')
    expect(msg.text).toContain('main')
    expect(msg.html).toContain('Hi Ada Lovelace')
    expect(msg.html).toContain('href="https://forms.labs.flexion.us/main/"')
    expect(msg.html).toContain('main')
  })

  it('falls back to the login when the name is blank', () => {
    const msg = renderAccessApprovedEmail({ ...input, name: '  ' })
    expect(msg.text).toContain('Hi ada')
    expect(msg.html).toContain('Hi ada')
  })

  it('HTML-escapes every interpolated value', () => {
    const msg = renderAccessApprovedEmail({
      name: '<script>alert(1)</script>',
      login: 'x',
      deploymentUrl: 'https://example.com/?a=1&b="2"',
      deploymentName: '<b>dep</b>',
    })
    expect(msg.html).not.toContain('<script>')
    expect(msg.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(msg.html).toContain(
      'href="https://example.com/?a=1&amp;b=&quot;2&quot;"',
    )
    expect(msg.html).toContain('&lt;b&gt;dep&lt;/b&gt;')
    expect(msg.html).not.toContain('<b>dep</b>')
  })

  it('does not include a recipient', () => {
    const msg = renderAccessApprovedEmail(input) as Record<string, unknown>
    expect(msg.to).toBeUndefined()
  })
})
