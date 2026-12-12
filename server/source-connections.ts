// The connections Canvas holds to each connection: SSH socket forwards and open terminals.
import { runOperation } from './source-cli.ts'
import { createHash, randomUUID } from 'node:crypto'
import { closeSocketTunnels, ensureSocketTunnel } from './ssh-tunnels.ts'
import { isLoopbackHost } from './loopback.ts'
import { connectionKey, type Connection } from './state.ts'
import { commandEnvironment, sshOptions, validateConnection } from './source-command.ts'

const active = new Set<{
  connectionId: string
  spaceId: string
  windowId: string
  cleanup(): Promise<void>
}>()
const preparing = new Map<string, number>()

async function releaseIdleConnections(connectionId: string): Promise<void> {
  if (
    !preparing.has(connectionId) &&
    ![...active].some((item) => item.connectionId === connectionId)
  )
    await closeRuntimeConnections(connectionId)
}

/** Quotes one argument for the remote POSIX login shell; never concatenate raw input. */

export async function prepareLoopback(connection: Connection, host: string, port: number) {
  if (!isLoopbackHost(host) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid loopback endpoint')
  validateConnection(connection)
  if (connection.transport === 'local') return { hostname: host, close: async () => {} }
  // Capture and URL previews own independent lifetimes, even at one endpoint.
  const key = `web:${socketTunnelIdentity(connection, [host, String(port)])}:${randomUUID()}`
  const tunnel = await ensureSocketTunnel({
    connectionId: `web:${connection.id}`,
    key,
    sshArgs: sshOptions(connection),
    env: commandEnvironment(),
    discover: async () => ({}),
    tcp: { 'web.sock': { host, port } },
  })
  return { socketPath: tunnel.sockets['web.sock']!, close: () => tunnel.close() }
}

function socketTunnelIdentity(
  connection: Connection,
  paths: string[],
  reverse: Record<string, { remotePath: string; localPath: string }> = {},
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        connection.id,
        connection.target,
        connection.sshIdentityFile,
        connection.sshKnownHostsFile,
        paths,
        Object.entries(reverse).sort(([a], [b]) => a.localeCompare(b)),
      ]),
    )
    .digest('hex')
}

export function tunnelRequest(
  connection: Connection,
  endpoints: Record<string, string>,
  reverse?: Record<string, { remotePath: string; localPath: string }>,
  cleanupRemote?: () => Promise<void>,
  lifecycleSourceId = connection.id,
) {
  const ssh = sshOptions(connection)
  return {
    connectionId: lifecycleSourceId,
    key: socketTunnelIdentity(connection, Object.values(endpoints), reverse),
    sshArgs: ssh,
    env: commandEnvironment(),
    discover: async () => endpoints,
    ...(reverse
      ? {
          reverse,
          inspectReverse: async (
            operation: 'prepare' | 'ready' | 'clean',
            identities: Record<string, string | null>,
          ) =>
            JSON.parse(
              await runOperation(
                connection,
                'reverse-sockets',
                [operation, JSON.stringify(identities)],
                {
                  timeoutMs: 8000,
                },
              ),
            ) as Record<string, string>,
        }
      : {}),
    ...(cleanupRemote ? { cleanupRemote } : {}),
  }
}

const releases = new Set<(connectionId?: string) => void>()
/** Something a runtime keeps open for a connection, released with the connection's connections. */
export function onRelease(release: (connectionId?: string) => void) {
  releases.add(release)
}
const discovered = new Map<string, { connectionId: string; value: unknown }>()
/** Where the connection's runtime listens, looked up again only after connecting there failed. */
export async function rememberEndpoint<T>(
  connection: Connection,
  discover: () => Promise<T>,
): Promise<T> {
  const key = connectionKey(connection)
  const known = discovered.get(key)
  if (known) return known.value as T
  const value = await discover()
  discovered.set(key, { connectionId: connection.id, value })
  return value
}
export function forgetEndpoint(connection: Connection) {
  discovered.delete(connectionKey(connection))
}
/** Close only Canvas-owned socket forwards; no workstation SSH configuration changes. */
export async function closeRuntimeConnections(connectionId?: string): Promise<void> {
  for (const release of releases) release(connectionId)
  for (const [key, endpoint] of discovered)
    if (connectionId === undefined || endpoint.connectionId === connectionId) discovered.delete(key)
  await closeSocketTunnels(connectionId)
}

/** Keeps the connection's connections up until the returned hold is released. */
export function holdConnections(connection: Connection): AsyncDisposable {
  preparing.set(connection.id, (preparing.get(connection.id) || 0) + 1)
  let held = true
  return {
    async [Symbol.asyncDispose]() {
      if (!held) return
      held = false
      const count = preparing.get(connection.id)! - 1
      if (count) preparing.set(connection.id, count)
      else preparing.delete(connection.id)
      await releaseIdleConnections(connection.id)
    },
  }
}
/** Keeps the connection's connections up while `operation` runs, and releases them if unused after. */
export async function holding<T>(connection: Connection, operation: () => Promise<T>): Promise<T> {
  await using _held = holdConnections(connection)
  return await operation()
}

/**
 * Keeps the connection's connections up while a terminal of this window is open. The handle's cleanup
 * runs `close` once.
 */
export function trackTerminal(
  connection: Connection,
  spaceId: string,
  windowId: string,
  close: () => void = () => {},
) {
  let closed = false
  const handle = {
    connectionId: connection.id,
    spaceId,
    windowId,
    cleanup: async () => {
      if (closed) return
      closed = true
      close()
      active.delete(handle)
      await releaseIdleConnections(connection.id)
    },
  }
  active.add(handle)
  return handle
}

/** Closes the open terminals `match` picks. */
export async function closeTerminals(
  match: (terminal: { connectionId: string; spaceId: string; windowId: string }) => boolean,
) {
  await Promise.all([...active].filter(match).map((terminal) => terminal.cleanup()))
}
