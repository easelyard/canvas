import { sanitizeEditorAuthority } from '../../../../shared/editor-target.ts'
import { isAbsolutePath, normalizePath } from '../../../../shared/machine-path.ts'

/** Opening an external editor is browser presentation, not a backend command. */
export function vscodeDirectoryUri(authority: unknown, path: string): string {
  if (!isAbsolutePath(path)) throw new Error('Invalid directory path')
  const destination = sanitizeEditorAuthority(authority)
  const remote = Array.from(new TextEncoder().encode(JSON.stringify(destination)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  // VS Code names a drive below the root: `/C:/project`.
  const encodedPath = normalizePath(path)
    .replace(/^(?!\/)/u, '/')
    .split('/')
    .map((segment) =>
      encodeURIComponent(segment).replace(
        /[!'()*]/gu,
        (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join('/')
  return `vscode://vscode-remote/ssh-remote+${remote}${encodedPath}`
}
