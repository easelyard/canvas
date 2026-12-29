// Where a runtime on a connection listens, remembered until connecting there fails.
import type { MachineRequest } from '../shared/connect.ts'
import { connectionIdOf, connectionKey, type Connection, type RuntimeConnection } from './model.ts'

/** The machine request that finds a runtime's native sockets. */
export const discoverRuntime = (
  runtime: RuntimeConnection,
): Extract<MachineRequest, { operation: 'discover-runtime' }> => ({
  operation: 'discover-runtime',
  runtime: runtime.runtime,
  ...(runtime.herdrSession ? { session: runtime.herdrSession } : {}),
  ...(runtime.herdrSocket ? { socket: runtime.herdrSocket } : {}),
})

/** The machine request that explicitly starts a runtime on its machine. */
export const startRuntimeRequest = (
  runtime: RuntimeConnection,
): Extract<MachineRequest, { operation: 'start-runtime' }> => ({
  operation: 'start-runtime',
  runtime: runtime.runtime,
  ...(runtime.herdrSession ? { session: runtime.herdrSession } : {}),
  ...(runtime.herdrSocket ? { socket: runtime.herdrSocket } : {}),
})

const discovered = new Map<string, { connectionId: string; value: unknown }>()

export async function rememberEndpoint<T>(
  connection: Connection | RuntimeConnection,
  discover: () => Promise<T>,
): Promise<T> {
  const key = connectionKey(connection)
  const known = discovered.get(key)
  if (known) return known.value as T
  const value = await discover()
  discovered.set(key, { connectionId: connectionIdOf(connection), value })
  return value
}

export function forgetEndpoint(connection: Connection | RuntimeConnection) {
  discovered.delete(connectionKey(connection))
}

export function forgetEndpoints(connectionId?: string) {
  for (const [key, entry] of discovered)
    if (connectionId === undefined || entry.connectionId === connectionId) discovered.delete(key)
}
