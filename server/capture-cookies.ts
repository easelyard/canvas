// The cookies one captured application set, kept in memory for as long as the capture lasts.
//
// A browser's own Cookie header is neither trusted nor required: an ingress proxy may strip it, and
// it holds Canvas's cookies. Only the application's responses fill this jar.

interface AppCookie {
  name: string
  value: string
  path: string
  expires?: number
  secure: boolean
}

const cookieName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u
const MAX_COOKIES = 64
const MAX_COOKIE = 16384
const withoutQuery = (path: string) => path.split('?')[0]!

export class CaptureCookies {
  private readonly cookies = new Map<string, AppCookie>()

  /**
   * Takes the Set-Cookie lines answered for `path`. An application may issue a Path of its own or
   * one under its public prefix, any of `mounts`; both are kept as the application's own path.
   */
  remember(lines: readonly string[], path: string, mounts: readonly string[]): void {
    this.prune()
    const requestPath = withoutQuery(path)
    for (const line of lines) {
      if (line.length > MAX_COOKIE) continue
      const parts = line.split(';'),
        at = parts[0]!.indexOf('='),
        name = parts[0]!.slice(0, at).trim()
      if (at < 1 || !cookieName.test(name)) continue
      const value = parts[0]!.slice(at + 1).trim()
      if (/[\x00-\x20\x7f]/u.test(value)) continue
      const attributes = new Map(
        parts.slice(1).map((part) => {
          const at = part.indexOf('=')
          return at < 0
            ? [part.trim().toLowerCase(), '']
            : [part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim()]
        }),
      )
      const declaredPath = attributes.get('path')
      const mount = mounts.find(
        (mount) => declaredPath === mount || declaredPath?.startsWith(mount + '/'),
      )
      const cookiePath = declaredPath?.startsWith('/')
        ? mount
          ? declaredPath.slice(mount.length) || '/'
          : declaredPath
        : requestPath.slice(0, requestPath.lastIndexOf('/')) || '/'
      const maxAge = attributes.get('max-age')
      let expires = attributes.has('expires') ? Date.parse(attributes.get('expires')!) : undefined
      if (maxAge !== undefined && /^-?\d+$/u.test(maxAge))
        expires = Date.now() + Number(maxAge) * 1000
      const key = name + '\n' + cookiePath
      if (expires !== undefined && expires <= Date.now()) {
        this.cookies.delete(key)
        continue
      }
      if (this.cookies.size >= MAX_COOKIES && !this.cookies.has(key)) continue
      this.cookies.set(key, {
        name,
        value,
        path: cookiePath,
        expires: Number.isNaN(expires) ? undefined : expires,
        secure: attributes.has('secure'),
      })
    }
  }

  /** The Cookie header for a request to `path`, or undefined when no cookie applies. */
  header(path: string, secure: boolean): string | undefined {
    this.prune()
    const requestPath = withoutQuery(path)
    return (
      [...this.cookies.values()]
        .filter(
          (cookie) =>
            (!cookie.secure || secure) &&
            (requestPath === cookie.path ||
              (requestPath.startsWith(cookie.path) &&
                (cookie.path.endsWith('/') || requestPath[cookie.path.length] === '/'))),
        )
        .sort((a, b) => b.path.length - a.path.length)
        .map((cookie) => cookie.name + '=' + cookie.value)
        .join('; ') || undefined
    )
  }

  clear(): void {
    this.cookies.clear()
  }

  private prune(): void {
    const now = Date.now()
    for (const [key, cookie] of this.cookies)
      if (cookie.expires !== undefined && cookie.expires <= now) this.cookies.delete(key)
  }
}
