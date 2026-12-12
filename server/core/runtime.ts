// The herdr-core runtime: its socket, resources, operations and windows.
import { ensureSocketTunnel } from '../ssh-tunnels.ts'
import { connectTransport } from '../connect-transport.ts'
import type { Duplex } from 'node:stream'
import type { RuntimeConnection } from '../state.ts'
import { CoreRpc } from '../core/rpc.ts'
import { localCoreSocket, parseCoreSocket } from '../core/endpoint.ts'
import { runOperation } from '../source-cli.ts'
import { CoreLayout } from '../core/layout.ts'
import { createCoreClient } from '../core/client.ts'
import { validateConnection } from '../source-command.ts'
import { watchCore } from './watch.ts'
import type { StartWatch } from '../source-follow.ts'
import {
  forgetEndpoint,
  holding,
  rememberEndpoint,
  trackTerminal,
  tunnelRequest,
} from '../source-connections.ts'
import {
  DEFAULT_WAIT_SECONDS,
  type Runtime,
  type RuntimeListing,
  type TerminalControl,
  type WaitOutcome,
} from '../runtimes.ts'

async function discoverCoreSocket(
  connection: RuntimeConnection,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted()
  const location = { herdrSocket: connection.herdrSocket, herdrSession: connection.herdrSession }
  if (connection.transport === 'local') return localCoreSocket(location)
  return parseCoreSocket(
    await runOperation(connection, 'core-socket', [JSON.stringify(location)], { signal }),
  )
}

async function connectedCoreSocket(
  connection: RuntimeConnection,
  signal?: AbortSignal,
): Promise<string | Duplex> {
  const socket = await rememberEndpoint(connection, () => discoverCoreSocket(connection, signal))
  signal?.throwIfAborted()
  if (connection.transport === 'connect')
    return connectTransport.openSocket(connection.connectionId, socket)
  if (connection.transport === 'local') return socket
  const tunnel = await ensureSocketTunnel({
    ...tunnelRequest(connection, { 'core.sock': socket }),
    signal,
  })
  return tunnel.sockets['core.sock']!
}

async function withCore<T>(
  connection: RuntimeConnection,
  operation: (context: { layout: CoreLayout; rpc: CoreRpc }) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  validateConnection(connection)
  return holding(connection, async () => {
    const rpc = await connectCore(connection, signal)
    try {
      return await operation({ layout: new CoreLayout(rpc), rpc })
    } finally {
      rpc.close()
    }
  })
}

async function connectCore(connection: RuntimeConnection, signal?: AbortSignal): Promise<CoreRpc> {
  try {
    const socket = await connectedCoreSocket(connection, signal)
    return typeof socket === 'string'
      ? await CoreRpc.connect(socket, { signal })
      : await CoreRpc.connectSocket(socket, { signal })
  } catch (error) {
    forgetEndpoint(connection)
    throw error
  }
}

const watch: StartWatch<RuntimeListing> = async (connection, handlers, signal) => {
  validateConnection(connection)
  const rpc = await connectCore(connection, signal)
  const layout = new CoreLayout(rpc)
  return watchCore(rpc, () => listingOf({ layout, rpc }), {
    snapshot: (value, read) => handlers.snapshot(value, read),
    ended(error) {
      forgetEndpoint(connection)
      handlers.ended(error)
    },
  })
}

/** Seconds Core may take beyond a wait it was given: to deliver, and to answer. */
const MARGIN_SECONDS = 90
const call = <T>(
  connection: RuntimeConnection,
  method: string,
  params: Record<string, unknown>,
  seconds: number,
  signal: AbortSignal,
  /** Input's last check: the call writes its request in the same turn. */
  ready?: () => void,
) =>
  withCore(
    connection,
    ({ rpc }) => {
      ready?.()
      return rpc.call<T>(method, params, { timeoutMs: seconds * 1000, signal })
    },
    signal,
  )

/** Core's own terminal methods, which `canvas automation` mirrors. */
const control: TerminalControl = {
  async read(connection, terminal, lines, signal) {
    const result = await call<{ text: string; complete: boolean }>(
      connection,
      'terminal.read',
      { terminal, ...(lines !== undefined ? { lines } : {}) },
      30,
      signal,
    )
    return { text: String(result.text), complete: result.complete !== false }
  },
  async send(connection, terminal, text, { caller, wait, timeout, force }, { signal, ready }) {
    const seconds = timeout ?? DEFAULT_WAIT_SECONDS
    const result = await call<{ status?: string | null; wait?: WaitOutcome | null }>(
      connection,
      'terminal.send',
      {
        terminal,
        text,
        caller,
        ...(force ? { force } : {}),
        ...(wait ? { wait, timeout: seconds } : {}),
      },
      (wait ? seconds : 0) + MARGIN_SECONDS,
      signal,
      ready,
    )
    return { status: result.status ?? null, ...(wait ? { wait: result.wait ?? null } : {}) }
  },
  async keys(connection, terminal, keys, { caller, input: { signal, ready } }) {
    await call(
      connection,
      'terminal.keys',
      { terminal, keys, caller },
      MARGIN_SECONDS,
      signal,
      ready,
    )
  },
  wait: (connection, terminal, { caller, timeout, output }, signal) => {
    const seconds = timeout ?? DEFAULT_WAIT_SECONDS
    return call<WaitOutcome>(
      connection,
      'terminal.wait',
      { terminal, caller, timeout: seconds, ...(output !== undefined ? { output } : {}) },
      seconds + MARGIN_SECONDS,
      signal,
    )
  },
  interrupt: (connection, terminal, { timeout, input: { signal, ready } }) =>
    call<{ key: string; outcome: string }>(
      connection,
      'terminal.interrupt',
      { terminal, ...(timeout !== undefined ? { timeout } : {}) },
      (timeout ?? 10) + MARGIN_SECONDS,
      signal,
      ready,
    ),
}

/** What Core lists: its windows, its version, and its boot, which a new start of Core changes. */
async function listingOf({
  layout,
  rpc,
}: {
  layout: CoreLayout
  rpc: CoreRpc
}): Promise<RuntimeListing> {
  const snapshot = await layout.snapshot()
  return {
    spaces: layout.resources(snapshot),
    serverVersion: rpc.hello.version,
    bootId: snapshot.coreId,
  }
}

/** herdr-core, through one RPC connection per operation and per open window. */
export const coreRuntime: Runtime = {
  control,
  version: (connection, signal) =>
    withCore(connection, async ({ rpc }) => rpc.hello.version, signal),
  resources: (connection) => withCore(connection, listingOf),
  nativeSocket: (connection) => rememberEndpoint(connection, () => discoverCoreSocket(connection)),
  watch,
  createSpace: (connection, label, sourceSpaceId, referenceWindowId) =>
    withCore(connection, ({ layout }) =>
      layout.createSpace(label, sourceSpaceId, referenceWindowId),
    ),
  renameSpace: (connection, spaceId, label) =>
    withCore(connection, ({ layout }) => layout.renameSpace(spaceId, label)),
  closeSpace: (connection, spaceId) =>
    withCore(connection, ({ layout }) => layout.closeSpace(spaceId)),
  createWindow: (connection, spaceId, label, referenceWindowId) =>
    withCore(connection, ({ layout }) => layout.createWindow(spaceId, label, referenceWindowId)),
  renameWindow: (connection, spaceId, windowId, label) =>
    withCore(connection, ({ layout }) => layout.renameWindow(spaceId, windowId, label)),
  closeWindow: (connection, spaceId, windowId) =>
    withCore(connection, ({ layout }) => layout.closeWindow(spaceId, windowId)),
  async openTerminal(connection, spaceId, windowId) {
    const socket = await connectedCoreSocket(connection)
    const controller = new AbortController()
    let rpc: CoreRpc | undefined,
      connecting = false
    const { cleanup } = trackTerminal(connection, spaceId, windowId, () => {
      controller.abort()
      rpc?.close()
    })
    return {
      cleanup,
      connect: async (cols, rows) => {
        if (controller.signal.aborted || connecting || rpc)
          throw new Error('Core terminal handle is no longer available')
        connecting = true
        rpc =
          typeof socket === 'string'
            ? await CoreRpc.connect(socket, { signal: controller.signal })
            : await CoreRpc.connectSocket(socket, { signal: controller.signal })
        if (controller.signal.aborted) {
          rpc.close()
          throw new Error('Core terminal handle was closed')
        }
        return createCoreClient({
          rpc,
          layout: new CoreLayout(rpc),
          spaceId,
          tabId: windowId,
          cols,
          rows,
        })
      },
    }
  },
}
