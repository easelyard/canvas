// Where a runtime on a connection listens, remembered until connecting there fails.
import { connectionKey, type Connection, type RuntimeConnection } from './state.ts'

const discovered = new Map<string, { connectionId: string; value: unknown }>()

const owner = (connection: Connection | RuntimeConnection) =>
  'connectionId' in connection ? connection.connectionId : connection.id

export async function rememberEndpoint<T>(
  connection: Connection | RuntimeConnection,
  discover: () => Promise<T>,
): Promise<T> {
  const key = connectionKey(connection)
  const known = discovered.get(key)
  if (known) return known.value as T
  const value = await discover()
  discovered.set(key, { connectionId: owner(connection), value })
  return value
}

export function forgetEndpoint(connection: Connection | RuntimeConnection) {
  discovered.delete(connectionKey(connection))
}

export function forgetEndpoints(connectionId?: string) {
  for (const [key, entry] of discovered)
    if (connectionId === undefined || entry.connectionId === connectionId) discovered.delete(key)
}
