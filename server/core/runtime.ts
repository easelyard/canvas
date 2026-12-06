// The herdr-core runtime: its socket, resources, operations and windows.
import { ensureSocketTunnel } from '../ssh-tunnels.ts'
import type { Source } from '../state.ts'
import { CoreRpc } from '../core/rpc.ts'
import { localCoreSocket, parseCoreSocket } from '../core/endpoint.ts'
import { runOperation } from '../source-cli.ts'
import { CoreLayout } from '../core/layout.ts'
import { createCoreClient } from '../core/client.ts'
import { validateSource } from '../source-command.ts'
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

async function discoverCoreSocket(source: Source, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  const location = { herdrSocket: source.herdrSocket, herdrSession: source.herdrSession }
  if (source.transport === 'local') return localCoreSocket(location)
  return parseCoreSocket(
    await runOperation(source, 'core-socket', [JSON.stringify(location)], { signal }),
  )
}

async function connectedCoreSocket(source: Source, signal?: AbortSignal): Promise<string> {
  const socket = await rememberEndpoint(source, () => discoverCoreSocket(source, signal))
  signal?.throwIfAborted()
  if (source.transport === 'local') return socket
  const tunnel = await ensureSocketTunnel({
    ...tunnelRequest(source, { 'core.sock': socket }),
    signal,
  })
  return tunnel.sockets['core.sock']!
}

async function withCore<T>(
  source: Source,
  operation: (layout: CoreLayout, rpc: CoreRpc) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  validateSource(source)
  return holding(source, async () => {
    const rpc = await connectCore(source, signal)
    try {
      return await operation(new CoreLayout(rpc), rpc)
    } finally {
      rpc.close()
    }
  })
}

async function connectCore(source: Source, signal?: AbortSignal): Promise<CoreRpc> {
  try {
    return await CoreRpc.connect(await connectedCoreSocket(source, signal), { signal })
  } catch (error) {
    forgetEndpoint(source)
    throw error
  }
}

const watch: StartWatch<RuntimeListing> = async (source, handlers, signal) => {
  validateSource(source)
  const rpc = await connectCore(source, signal)
  const layout = new CoreLayout(rpc)
  return watchCore(rpc, () => listingOf(layout, rpc), {
    snapshot: (value, read) => handlers.snapshot(value, read),
    ended(error) {
      forgetEndpoint(source)
      handlers.ended(error)
    },
  })
}

/** Seconds Core may take beyond a wait it was given: to deliver, and to answer. */
const MARGIN_SECONDS = 90
const call = <T>(
  source: Source,
  method: string,
  params: Record<string, unknown>,
  seconds: number,
  signal: AbortSignal,
  /** Input's last check: the call writes its request in the same turn. */
  ready?: () => void,
) =>
  withCore(
    source,
    (_layout, rpc) => {
      ready?.()
      return rpc.call<T>(method, params, { timeoutMs: seconds * 1000, signal })
    },
    signal,
  )

/** Core's own terminal methods, which `canvas automation` mirrors. */
const control: TerminalControl = {
  async read(source, terminal, lines, signal) {
    const result = await call<{ text: string; complete: boolean }>(
      source,
      'terminal.read',
      { terminal, ...(lines !== undefined ? { lines } : {}) },
      30,
      signal,
    )
    return { text: String(result.text), complete: result.complete !== false }
  },
  async send(source, terminal, text, { caller, wait, timeout, force }, { signal, ready }) {
    const seconds = timeout ?? DEFAULT_WAIT_SECONDS
    const result = await call<{ status?: string | null; wait?: WaitOutcome | null }>(
      source,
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
  async keys(source, terminal, keys, caller, { signal, ready }) {
    await call(source, 'terminal.keys', { terminal, keys, caller }, MARGIN_SECONDS, signal, ready)
  },
  wait: (source, terminal, { caller, timeout, output }, signal) => {
    const seconds = timeout ?? DEFAULT_WAIT_SECONDS
    return call<WaitOutcome>(
      source,
      'terminal.wait',
      { terminal, caller, timeout: seconds, ...(output !== undefined ? { output } : {}) },
      seconds + MARGIN_SECONDS,
      signal,
    )
  },
  interrupt: (source, terminal, timeout, { signal, ready }) =>
    call<{ key: string; outcome: string }>(
      source,
      'terminal.interrupt',
      { terminal, ...(timeout !== undefined ? { timeout } : {}) },
      (timeout ?? 10) + MARGIN_SECONDS,
      signal,
      ready,
    ),
}

/** What Core lists: its windows, its version, and its boot, which a new start of Core changes. */
async function listingOf(layout: CoreLayout, rpc: CoreRpc): Promise<RuntimeListing> {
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
  version: (source, signal) => withCore(source, async (_layout, rpc) => rpc.hello.version, signal),
  resources: (source) => withCore(source, listingOf),
  nativeSocket: (source) => rememberEndpoint(source, () => discoverCoreSocket(source)),
  watch,
  createSpace: (source, label, sourceSpaceId, referenceWindowId) =>
    withCore(source, (layout) => layout.createSpace(label, sourceSpaceId, referenceWindowId)),
  renameSpace: (source, spaceId, label) =>
    withCore(source, (layout) => layout.renameSpace(spaceId, label)),
  closeSpace: (source, spaceId) => withCore(source, (layout) => layout.closeSpace(spaceId)),
  createWindow: (source, spaceId, label, referenceWindowId) =>
    withCore(source, (layout) => layout.createWindow(spaceId, label, referenceWindowId)),
  renameWindow: (source, spaceId, windowId, label) =>
    withCore(source, (layout) => layout.renameWindow(spaceId, windowId, label)),
  closeWindow: (source, spaceId, windowId) =>
    withCore(source, (layout) => layout.closeWindow(spaceId, windowId)),
  async openTerminal(source, spaceId, windowId) {
    const socket = await connectedCoreSocket(source)
    const controller = new AbortController()
    let rpc: CoreRpc | undefined,
      connecting = false
    const { cleanup } = trackTerminal(source, spaceId, windowId, () => {
      controller.abort()
      rpc?.close()
    })
    return {
      cleanup,
      connect: async (cols, rows) => {
        if (controller.signal.aborted || connecting || rpc)
          throw new Error('Core terminal handle is no longer available')
        connecting = true
        rpc = await CoreRpc.connect(socket, { signal: controller.signal })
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
