import { isRuntimeSession } from '../../../../shared/runtime-settings.ts'
import { isRuntimeSocket } from '../../../../shared/socket-path.ts'
import type { Connection, Runtime } from '../../api/types.ts'

/** One runtime as the connection dialog holds it: its key stays the same once it is saved. */
export type RuntimeDraft = Omit<Runtime, 'id' | 'connectionId'> & { key: string; id?: string }

/** The name a runtime of each kind starts with. */
export const defaultRuntimeName = { hc: 'Core', herdr: 'herdr' } as const

/** Why each field of a connection cannot be saved, as `app.*` messages; the server agrees. */
export function connectionProblems({
  name,
  transport,
  target,
}: Pick<Connection, 'name' | 'transport' | 'target'>) {
  return {
    name: name.trim() ? undefined : 'app.connectionNameRequired',
    target: transport !== 'ssh' || target?.trim() ? undefined : 'app.sshRequired',
  }
}

/** Why each field of a runtime cannot be saved. A session and a socket are optional. */
export function runtimeProblems({
  name,
  runtime,
  herdrSession,
  herdrSocket,
}: Omit<RuntimeDraft, 'key'>) {
  const session = herdrSession?.trim()
  const socket = herdrSocket?.trim()
  return {
    name: name.trim() ? undefined : 'app.runtimeNameRequired',
    herdrSession: !session || isRuntimeSession(session) ? undefined : 'app.sessionInvalid',
    herdrSocket: !socket || isRuntimeSocket(runtime, socket) ? undefined : 'app.socketInvalid',
  }
}
