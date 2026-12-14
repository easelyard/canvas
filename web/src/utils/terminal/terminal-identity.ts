import type { Connection, RuntimeResource } from '../../api/types.ts'

/** The native tab, not its name, canvas reference or browser tab, owns the preference. */
export function terminalIdentityKey(
  instance: string,
  connection: Connection,
  runtimeId: string,
  windowId: string,
) {
  return JSON.stringify([
    instance,
    connection.id,
    connection.transport,
    connection.transport === 'ssh' ? connection.target?.trim() || '' : '',
    connection.transport === 'ssh' ? connection.sshIdentityFile || '' : '',
    connection.transport === 'ssh' ? connection.sshKnownHostsFile || '' : '',
    runtimeId,
    windowId,
  ])
}

const prefixes = ['canvas:terminal-settings:', 'canvas:window-canvas:']
/** Remove individual confirmed-closed tabs; unrelated concurrent writes remain untouched. */
export function pruneTerminalPreferences(
  instance: string,
  connections: readonly Connection[],
  runtimes: readonly import('../../api/types.ts').Runtime[],
  resources: readonly RuntimeResource[],
  storage?: Storage,
) {
  const configured = new Map(connections.map((connection) => [connection.id, connection]))
  const online = new Map(
    resources
      .filter((connection) => connection.status === 'online' && !connection.error)
      .map((connection) => [
        connection.id,
        new Set(connection.spaces.flatMap((space) => space.windows.map((window) => window.id))),
      ]),
  )
  try {
    storage ||= localStorage
    for (let index = storage.length - 1; index >= 0; index--) {
      const key = storage.key(index)
      const prefix = prefixes.find((prefix) => key?.startsWith(prefix))
      if (!key || !prefix) continue
      let identity: unknown
      try {
        identity = JSON.parse(key.slice(prefix.length))
      } catch {
        continue
      }
      if (
        !Array.isArray(identity) ||
        identity.length !== 8 ||
        identity.some((value) => typeof value !== 'string') ||
        identity[0] !== instance
      )
        continue
      const connection = configured.get(identity[1]),
        runtimeId = identity[6],
        windowId = identity[7]
      if (
        !connection ||
        connection.transport !== identity[2] ||
        (connection.transport === 'ssh' && (connection.target?.trim() || '') !== identity[3]) ||
        (connection.transport === 'ssh' && (connection.sshIdentityFile || '') !== identity[4]) ||
        (connection.transport === 'ssh' && (connection.sshKnownHostsFile || '') !== identity[5]) ||
        !runtimes.some(
          (runtime) => runtime.id === runtimeId && runtime.connectionId === connection.id,
        ) ||
        key !== prefix + terminalIdentityKey(instance, connection, runtimeId, windowId) ||
        (online.has(runtimeId) && !online.get(runtimeId)!.has(windowId))
      )
        storage.removeItem(key)
    }
  } catch {
    /* Storage may be unavailable. */
  }
}
