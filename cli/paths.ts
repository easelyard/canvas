import nodePath from 'node:path'

/**
 * `path` relative to `root`: empty for the root itself, undefined outside it. Between two Windows
 * drives `relative` returns an absolute path.
 */
export function within(root: string, path: string, platform = nodePath) {
  const inside = platform.relative(root, path)
  const outside =
    inside === '..' || inside.startsWith(`..${platform.sep}`) || platform.isAbsolute(inside)
  return outside ? undefined : inside
}
