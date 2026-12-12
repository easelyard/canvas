import type { Store, Connection, Runtime, RuntimeConnection } from './state.ts'
import { connectionRuntime } from './state.ts'
import { testRuntimeId, testSourceId } from './test-ids.ts'

export function createTestConnection(store: Store, options: Partial<Connection> = {}): Connection {
  return store.put<Connection>('connection', {
    id: options.id ?? testSourceId(),
    name: 'Fixture',
    transport: 'local',
    ...options,
  })
}

export function createTestRuntime(
  store: Store,
  connection: Connection,
  options: Partial<Runtime> = {},
): RuntimeConnection {
  const runtime = store.put<Runtime>('runtime', {
    id: options.id ?? testRuntimeId(),
    connectionId: options.connectionId ?? connection.id,
    ...options,
    name: options.name ?? 'herdr',
    runtime: options.runtime ?? 'herdr',
  })
  return store.requireRuntime(runtime.id).runtime
}

export function testRuntimeConnection(
  connection: Connection,
  options: Partial<Runtime> = {},
): RuntimeConnection {
  const runtime: Runtime = {
    id: options.id ?? testRuntimeId(),
    connectionId: options.connectionId ?? connection.id,
    name: 'herdr',
    runtime: 'herdr',
    ...options,
  }
  return connectionRuntime(connection, runtime)
}
