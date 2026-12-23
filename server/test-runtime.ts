import type { Connection, Runtime, RuntimeConnection } from './model.ts'
import type { Store } from './state.ts'
import { connectionRuntime } from './model.ts'
import { testRuntimeId, testConnectionId } from './test-ids.ts'

export function createTestConnection(store: Store, options: Partial<Connection> = {}): Connection {
  return store.put<Connection>('connection', {
    id: options.id ?? testConnectionId(),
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
  const created = store.createRuntime({
    id: options.id ?? testRuntimeId(),
    connectionId: options.connectionId ?? connection.id,
    ...options,
    name: options.name ?? 'herdr',
    runtime: options.runtime ?? 'herdr',
  })
  return store.requireRuntime(created.id).runtime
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
