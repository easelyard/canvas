// Paths on a connected machine, for code that also runs in the browser, where `node:path` is
// unavailable. It follows Node's `path.posix`, and takes Windows drive paths too. Normalizing writes
// those with `/`, which Windows accepts.

export const isWindowsDrivePath = (value: string) => /^[A-Za-z]:[\\/]/u.test(value)

/** An absolute path on some machine, without control characters. */
export const isAbsolutePath = (value: unknown): value is string =>
  typeof value === 'string' &&
  (value.startsWith('/') || isWindowsDrivePath(value)) &&
  value.length <= 8192 &&
  !/[\x00-\x1f\x7f]/u.test(value)

/** The path a `file:` URL names, from its encoded path: `/C:/a%20b` → `C:/a b`. */
export function fileUrlPath(encoded: string): string | undefined {
  try {
    const path = decodeURIComponent(encoded).replace(/^\/(?=[A-Za-z]:[\\/])/u, '')
    return isAbsolutePath(path) && !path.startsWith('//') ? path : undefined
  } catch {
    return
  }
}

/** `/a/./b/../c//d/` → `/a/c/d/`; a trailing slash stays, as Node keeps it. */
export function normalizePath(path: string): string {
  if (isWindowsDrivePath(path))
    return path.slice(0, 2) + normalizePath(path.slice(2).replaceAll('\\', '/'))
  const absolute = path.startsWith('/'),
    trailing = path.endsWith('/') && path.length > 1
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length && parts.at(-1) !== '..') parts.pop()
      else if (!absolute) parts.push('..')
      continue
    }
    parts.push(part)
  }
  const joined = parts.join('/')
  if (absolute) return `/${joined}${trailing && joined ? '/' : ''}`
  return (joined || '.') + (trailing && joined ? '/' : '')
}

/** `relative` against an absolute `base`, without a trailing slash. */
export function resolvePath(base: string, relative: string): string {
  const resolved = normalizePath(isAbsolutePath(relative) ? relative : `${base}/${relative}`)
  return /^(?:[A-Za-z]:)?\/$/u.test(resolved) ? resolved : resolved.replace(/\/$/u, '')
}

/**
 * The last part's extension, as `path.posix.extname` gives it: from its last dot, except a dot that
 * starts the name (`.bashrc`) and the name `..`.
 */
export function pathExtension(path: string): string {
  const name = path.replace(/\/+$/u, '').split('/').at(-1) ?? ''
  const dot = name.lastIndexOf('.')
  return dot <= 0 || name === '..' ? '' : name.slice(dot)
}
