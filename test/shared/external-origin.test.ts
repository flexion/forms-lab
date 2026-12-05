import { describe, expect, it } from 'bun:test'
import { getExternalOrigin } from '../../src/shared/external-origin'

function req(url: string, headers: Record<string, string> = {}) {
  return {
    url,
    header: (name: string) => headers[name.toLowerCase()],
  }
}

describe('getExternalOrigin', () => {
  it('uses the request URL when no proxy headers are present', () => {
    expect(getExternalOrigin(req('http://localhost:3000/x'))).toBe(
      'http://localhost:3000',
    )
  })

  it('prefers forwarded proto and host from the reverse proxy', () => {
    expect(
      getExternalOrigin(
        req('http://localhost:3000/x', {
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'forms.example.com',
          host: 'localhost:3000',
        }),
      ),
    ).toBe('https://forms.example.com')
  })

  it('falls back to the Host header', () => {
    expect(
      getExternalOrigin(
        req('http://localhost:3000/x', { host: 'forms.example.com' }),
      ),
    ).toBe('http://forms.example.com')
  })
})
