import type { TerminalConnection } from '../../utils/terminal/terminal-channels.ts'
import { vscodeDirectoryUri } from '../../utils/terminal/editor-links.ts'
import { isAbsolutePath } from '../../../../shared/machine-path.ts'
import { createRequestQueue } from '../request-queue.ts'

interface DirectoryRequest {
  id: string
  path: string
  uri?: string
}
const queue = createRequestQueue<DirectoryRequest>()
export const {
  current: directoryRequest,
  dismiss: dismissDirectory,
  clear: clearDirectories,
} = queue

function request(id: string, path: string, authority?: unknown): DirectoryRequest {
  if (!isAbsolutePath(path)) throw new Error('Invalid directory path')
  return {
    id,
    path,
    uri: authority === undefined ? undefined : vscodeDirectoryUri(authority, path),
  }
}
export function presentDirectory(id: string, path: string, authority?: unknown) {
  queue.add(request(id, path, authority))
}

export function receiveDirectory(
  connection: TerminalConnection,
  message: Record<string, unknown>,
): boolean {
  if (message.type !== 'open-directory') return false
  const { id, path, authority } = message
  if (typeof id !== 'string' || !id || id.length > 256 || typeof path !== 'string' || !authority)
    return true
  let directory: DirectoryRequest
  try {
    directory = request(id, path, authority)
  } catch {
    return true
  }
  if (queue.first(connection, id)) queue.add(directory)
  // Receipt, not editor launch, releases the terminal CLI.
  connection.send({ type: 'directory-received', id })
  return true
}
