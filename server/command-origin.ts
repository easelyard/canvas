// Which runtime and terminal a CLI command comes from: the terminal it names, or the pane it says
// it runs in. Either is looked for on the command's own connection alone.
import { isNamedPipe } from '../shared/socket-path.ts'
import type { OriginRefusal } from '../shared/doctor.ts'
import type { Connection, Runtime, RuntimeConnection } from './model.ts'
import type { RuntimeSnapshot, TerminalSnapshot } from './runtime.ts'
import { paneAddress, topology } from './runtimes.ts'
import type { Store } from './state.ts'

export interface OriginServices {
  store: Store
  /** Whether the machine runs `canvas connect`, through which its runtimes are reached. */
  online(connectionId: string): boolean
  snapshot(runtime: RuntimeConnection): Promise<RuntimeSnapshot>
  /** The native sockets a runtime listens on, as the machine reports them. */
  runtimeSockets(runtime: RuntimeConnection): Promise<string[]>
}

/** What a command says of where it comes from. */
export interface OriginRequest {
  /** The terminal a person or an agent named; its pane is then not asked about. */
  terminalId?: string
  /** Empty outside any pane. */
  paneId: string
  nativeSocket?: string
}

export interface Origin {
  runtime?: RuntimeConnection
  window?: TerminalSnapshot
  /** Why the terminal, pane or runtime a command names is not one to use. */
  refused?: OriginRefusal
}

export async function commandOrigin(
  services: OriginServices,
  connection: Connection,
  { terminalId, paneId, nativeSocket }: OriginRequest,
): Promise<Origin> {
  const { store, online, snapshot } = services
  if (!online(connection.id)) return { refused: 'connection-offline' }
  const named = terminalId !== undefined
  const missing = named ? 'terminal-not-found' : 'pane-not-found'
  const runtime = named
    ? runtimeOf(store, connection, terminalId)
    : nativeSocket && (await runtimeAt(services, connection, nativeSocket))
  if (!runtime) {
    if (named || paneId) return { refused: missing }
    return nativeSocket ? { refused: 'runtime-not-found' } : {}
  }
  if (!named && !paneId) return { runtime }
  const listing = topology(store, runtime, await snapshot(runtime))
  if (listing.status !== 'online') return { runtime, refused: 'runtime-offline' }
  const window = listing.spaces
    .flatMap((space) => space.terminals)
    .find((window) =>
      named
        ? window.id === terminalId
        : window.panes.some((pane) => paneAddress(runtime, pane) === paneId),
    )
  if (window) return { runtime, window }
  // A closed terminal gets the answer of one that never was.
  return named ? { refused: missing } : { runtime, refused: missing }
}

/** The runtime of a terminal of this connection; a terminal elsewhere is as unknown as none. */
function runtimeOf(store: Store, connection: Connection, terminalId: string) {
  const terminal = store.directory.find(terminalId)
  const resolved = terminal && store.resolveRuntime(terminal.runtimeId)
  return resolved?.connection.id === connection.id ? resolved.runtime : undefined
}

/** The runtime a command names, by the native socket it reported itself at. */
async function runtimeAt(
  { store, runtimeSockets }: OriginServices,
  connection: Connection,
  nativeSocket: string,
) {
  const key = (socket: string) => (isNamedPipe(socket) ? socket.toLowerCase() : socket)
  const matches: RuntimeConnection[] = []
  for (const { id, connectionId } of store.list<Runtime>('runtime')) {
    if (connectionId !== connection.id) continue
    const runtime = store.resolveRuntime(id)?.runtime
    const sockets = runtime ? await runtimeSockets(runtime).catch(() => []) : []
    if (sockets.some((socket) => key(socket) === key(nativeSocket))) matches.push(runtime!)
  }
  // Runtimes sharing a socket are the same server twice: neither is the one the command meant.
  return matches.length === 1 ? matches[0] : undefined
}
