/** The parts of an incoming request needed to work out its public origin. */
export interface OriginRequest {
  url: string
  header(name: string): string | undefined
}

/**
 * External origin (scheme + host) of a request, for building absolute links.
 * Behind a reverse proxy like Caddy the internal request is http://localhost,
 * so X-Forwarded-Proto and X-Forwarded-Host/Host take precedence.
 */
export function getExternalOrigin(req: OriginRequest): string {
  const proto =
    req.header('x-forwarded-proto') ||
    new URL(req.url).protocol.replace(':', '')
  const host =
    req.header('x-forwarded-host') ||
    req.header('host') ||
    new URL(req.url).host
  return `${proto}://${host}`
}
