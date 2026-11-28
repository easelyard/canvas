// POSIX path arithmetic for code that also runs in the browser, where `node:path` is unavailable.
// It follows Node's `path.posix` for the absolute paths this code handles.

/** `/a/./b/../c//d/` → `/a/c/d/`; a trailing slash stays, as Node keeps it. */
export function normalizePath(path: string): string {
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

/** `relative` against an absolute `base`, as `path.posix.resolve(base, relative)` does. */
export function resolvePath(base: string, relative: string): string {
  const resolved = normalizePath(relative.startsWith('/') ? relative : `${base}/${relative}`)
  return resolved.length > 1 && resolved.endsWith('/') ? resolved.slice(0, -1) : resolved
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
