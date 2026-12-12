// Which Canvas pages may embed the preview origin. One list, read when the origin is built, makes
// both its `frame-ancestors` header and the origin check its shell applies to every message, so the
// two cannot disagree.
//
// Loopback is allowed so a frontend under development (`npm run dev`, `canvas serve`) can preview
// sites against the deployed origin. That admits any page the user's own machine serves, which is
// acceptable because the preview origin holds nothing: no data, no credentials, no state of its own.
// Browsers partition its storage and service worker by the embedding site, so a loopback page that
// embeds it sees only what that page itself hands over, never what a Canvas page did. A browser that
// still allows third-party cookies shares the cookies a previewed site set for itself, but only on
// that site's subdomain, named by a server address and an Asset ID the page does not know, and they
// are the site's own cookies, never Canvas's.

/** The production frontends, then loopback for development. */
export const defaultAncestors = [
  'https://c.zzs1.cn',
  'https://c.zzi.su',
  'https://canvas-c0k.pages.dev',
  'https://*.canvas-c0k.pages.dev',
  'https://127.0.0.1:*',
  'http://127.0.0.1:*',
  'http://localhost:*',
]

const connection = /^(https?):\/\/(\*\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::(\*|\d{1,5}))?$/u

/**
 * The list given at build time as space-separated CSP host connections (`CANVAS_PREVIEW_ANCESTORS`),
 * else the default. Each must name a scheme and a host, with a `*.` subdomain wildcard and a port
 * or `*` for any port allowed.
 */
export function frameAncestors(value = ''): string[] {
  const list = value.trim() ? value.trim().split(/\s+/u) : defaultAncestors
  for (const item of list)
    if (!connection.test(item)) throw new Error(`Invalid frame ancestor: ${item}`)
  return list
}

/**
 * Whether a message's origin is one of the connections, matched as the browser matches
 * `frame-ancestors`, except that a scheme must match exactly: a wildcard host needs at least one
 * label before its suffix, and a connection without a port admits only the scheme's default port.
 */
export function originAllowed(origin: string, connections: readonly string[]): boolean {
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.origin !== origin) return false
  return connections.some((item) => {
    const [, scheme, wildcard, host, port] = connection.exec(item) || []
    if (!scheme || `${scheme}:` !== url.protocol) return false
    if (wildcard ? !url.hostname.endsWith(`.${host}`) : url.hostname !== host) return false
    return port === '*' || url.port === (port ?? '')
  })
}
