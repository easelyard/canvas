import { isRuntimeSession } from '../../../../shared/runtime-settings.ts'
import { isRuntimeSocket } from '../../../../shared/socket-path.ts'
import type { Connection, Runtime } from '../../api/types.ts'

// The connection editor's draft, checked before its first request. The server applies the same
// session and socket rules; names over 100 characters share the one 100-character message, and
// the inputs already cap the length.

/** The longest connection or runtime name the server stores. */
const nameMax = 100

/** One runtime as the editor holds it, saved or not. */
export interface RuntimeDraft {
  name: string
  runtime: Runtime['runtime']
  herdrSession?: string
  herdrSocket?: string
}

/** The connection fields the editor validates; the transport decides whether a target is needed. */
export interface ConnectionDraft {
  name: string
  transport: Connection['transport']
  target?: string
}

/** The `app.*` copy key that names a broken rule. */
export type RuntimeDraftMessage =
  | 'app.connectionNameRequired'
  | 'app.runtimeNameLong'
  | 'app.sshRequired'
  | 'app.runtimeNameRequired'
  | 'app.sessionInvalid'
  | 'app.socketInvalid'

/** The first field the draft breaks, in form order. */
export interface RuntimeDraftProblem {
  /** The field to mark: the connection's own, or one of a runtime's. */
  field: 'connectionName' | 'target' | 'runtimeName' | 'session' | 'socket'
  /** The runtime row the field belongs to; absent for the connection's fields. */
  runtime?: number
  /** The `app.*` key of the message the field shows. */
  message: RuntimeDraftMessage
}

/** Which rule a connection name breaks, if any. */
export function connectionNameError(name: string): RuntimeDraftMessage | undefined {
  const trimmed = name.trim()
  if (!trimmed) return 'app.connectionNameRequired'
  if (trimmed.length > nameMax) return 'app.runtimeNameLong'
}

/** Which rule a runtime name breaks, if any. */
export function runtimeNameError(name: string): RuntimeDraftMessage | undefined {
  const trimmed = name.trim()
  if (!trimmed) return 'app.runtimeNameRequired'
  if (trimmed.length > nameMax) return 'app.runtimeNameLong'
}

/** Which rule an optional session breaks, if any. */
export function sessionError(session: string | undefined): RuntimeDraftMessage | undefined {
  const trimmed = session?.trim()
  if (trimmed && !isRuntimeSession(trimmed)) return 'app.sessionInvalid'
}

/** Which rule an optional socket path breaks, if any. */
export function socketError(
  socket: string | undefined,
  runtime: Runtime['runtime'],
): RuntimeDraftMessage | undefined {
  const trimmed = socket?.trim()
  if (trimmed && !isRuntimeSocket(runtime, trimmed)) return 'app.socketInvalid'
}

/** The first problem in form order, or undefined when the whole draft may be sent. */
export function runtimeDraftError(
  connection: ConnectionDraft,
  runtimes: readonly RuntimeDraft[],
): RuntimeDraftProblem | undefined {
  const connectionName = connectionNameError(connection.name)
  if (connectionName) return { field: 'connectionName', message: connectionName }
  if (connection.transport === 'ssh' && !connection.target?.trim())
    return { field: 'target', message: 'app.sshRequired' }
  for (const [index, runtime] of runtimes.entries()) {
    const name = runtimeNameError(runtime.name)
    if (name) return { field: 'runtimeName', runtime: index, message: name }
    const session = sessionError(runtime.herdrSession)
    if (session) return { field: 'session', runtime: index, message: session }
    const socket = socketError(runtime.herdrSocket, runtime.runtime)
    if (socket) return { field: 'socket', runtime: index, message: socket }
  }
  return undefined
}
