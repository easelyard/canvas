// A connection's runtime, whichever it is: its list, spaces, windows and terminals.
import type { RuntimeConnection } from './model.ts'
import type { Store } from './state.ts'
import type { WindowProgress } from '../shared/window-metadata.ts'
import { validateConnection } from './connection-command.ts'
import { readMark } from './sequence.ts'
import { ConnectionOffline } from './connect.ts'
import { machines } from './machine.ts'
import { parseCoreSocket } from './core/endpoint.ts'
import { discoverRuntime, forgetEndpoint, startRuntimeRequest } from './runtime-endpoints.ts'
import { parseHerdrSockets } from './herdr/api.ts'
import {
  followRuntime,
  refreshRuntime,
  wakeRuntime,
  type FollowListener,
  type Following,
} from './runtime-follow.ts'
import {
  requireSpace,
  type PaneSnapshot,
  type Runtime,
  type RuntimeListing,
  type RuntimeSnapshot,
  type TerminalControl,
  type TerminalHandle,
} from './runtime.ts'
import { coreRuntime } from './core/runtime.ts'
import { herdrRuntime } from './herdr/runtime.ts'

const runtimeOf = (connection: RuntimeConnection): Runtime =>
  connection.runtime === 'hc' ? coreRuntime : herdrRuntime

// An absent machine link tells us nothing about the runtime behind it.
export const runtimeFailureStatus = (error: unknown) =>
  error instanceof ConnectionOffline ? 'disconnected' : 'offline'

/** Whether a configured runtime answers on its machine, and which version it is. */
export async function probeRuntime(
  runtime: RuntimeConnection,
  signal?: AbortSignal,
): Promise<Pick<RuntimeSnapshot, 'status' | 'serverVersion'>> {
  try {
    return { status: 'online', serverVersion: await runtimeOf(runtime).version(runtime, signal) }
  } catch (error) {
    signal?.throwIfAborted()
    return { status: runtimeFailureStatus(error) }
  }
}

/** Explicitly starts a runtime on its machine and wakes any active watcher. */
export async function startRuntime(runtime: RuntimeConnection, signal?: AbortSignal) {
  validateConnection(runtime)
  forgetEndpoint(runtime)
  await machines().request(runtime, startRuntimeRequest(runtime), {
    signal,
    timeoutMs: 25_000,
  })
  forgetEndpoint(runtime)
  wakeRuntime(runtime)
}

/** The native sockets a runtime listens on, as its machine reports them. */
export async function runtimeSockets(runtime: RuntimeConnection): Promise<string[]> {
  const value = await machines().request(runtime, discoverRuntime(runtime), { timeoutMs: 5_000 })
  if (runtime.runtime === 'hc') return [parseCoreSocket(value)]
  const paths = parseHerdrSockets(value)
  return [paths.api, paths.client]
}

export async function snapshot(runtime: RuntimeConnection): Promise<RuntimeSnapshot> {
  const read = readMark()
  const result: RuntimeSnapshot = {
    id: runtime.id,
    runtime: runtime.runtime,
    name: runtime.name,
    status: 'online',
    readAt: read.at,
    readSequence: read.sequence,
    spaces: [],
  }
  try {
    Object.assign(result, await runtimeOf(runtime).list(runtime))
  } catch (error) {
    result.status = runtimeFailureStatus(error)
    result.error = error instanceof Error ? error.message : 'Connection failed'
  }
  return result
}

/**
 * The listing with Canvas's own terminal IDs. The directory says which terminals there are, and the
 * listing what each one shows: a failed listing leaves the directory as it was, and one overtaken
 * by a newer read neither brings a closed terminal back nor adds one.
 */
export function topology(
  store: Store,
  runtime: RuntimeConnection,
  listing: RuntimeSnapshot,
): RuntimeSnapshot {
  if (listing.status === 'online' && !store.directory.reconcile(runtime, listing))
    listing = { ...listing, status: 'offline', error: 'Connection changed', spaces: [] }
  const shown = new Map(
    listing.spaces.flatMap((space) => space.terminals).map((terminal) => [terminal.id, terminal]),
  )
  const spaces = store.directory.spaces(runtime.id).map(({ id, name, terminals }) => ({
    id,
    name,
    terminals: terminals.map(({ id, nativeTabId, name }) => ({
      status: 'unknown' as const,
      panes: [],
      ...shown.get(nativeTabId),
      id,
      name,
    })),
  }))
  if (listing.status === 'online') {
    const terminals = spaces.flatMap((space) => space.terminals)
    const panes = terminals.flatMap((terminal) => terminal.panes)
    store.automation.observe(
      { runtimeId: runtime.id },
      {
        windows: new Set(terminals.map((terminal) => terminal.id)),
        panes: new Set(panes.flatMap((pane) => paneAddress(runtime, pane) ?? [])),
      },
      listing.readSequence,
    )
  }
  return { ...listing, spaces }
}

/** Native addresses remain available to the control adapter only. */
export function publicTopology(listing: RuntimeSnapshot): RuntimeSnapshot {
  return {
    ...listing,
    spaces: listing.spaces.map((space) => ({
      ...space,
      terminals: space.terminals.map((t) => ({
        ...t,
        panes: t.panes.map(({ nativeTerminalAddress: _, ...p }) => p),
      })),
    })),
  }
}

/**
 * The connection's windows with the progress their open terminals report. The runtime's listing has
 * none, and a browser takes this listing over the progress it was last sent.
 */
export function withProgress(
  listing: RuntimeSnapshot,
  progress: ReadonlyMap<string, WindowProgress>,
): RuntimeSnapshot {
  if (!progress.size) return listing
  return {
    ...listing,
    spaces: listing.spaces.map((space) => ({
      ...space,
      terminals: space.terminals.map((window) => {
        const value = progress.get(window.id)
        return value ? { ...window, progress: value } : window
      }),
    })),
  }
}

/** The runtime's control of its terminals; a pane is addressed as that runtime names it. */
export function terminalControl(connection: RuntimeConnection): TerminalControl {
  validateConnection(connection)
  return runtimeOf(connection).control
}
/** The address a runtime gives a pane: Core's terminal, or herdr's pane. */
export const paneAddress = (connection: RuntimeConnection, pane: PaneSnapshot) =>
  connection.runtime === 'hc' ? pane.nativeTerminalAddress : pane.id

/** Follows what the connection lists, until disposed. */
export const followTopology = (
  connection: RuntimeConnection,
  listener: FollowListener<RuntimeListing>,
): Following => followRuntime(connection, runtimeOf(connection).watch, listener)

/** A change Canvas makes is read again: not every runtime announces every one. */
async function changing<T>(
  connection: RuntimeConnection,
  change: (runtime: Runtime) => Promise<T>,
): Promise<T> {
  try {
    return await change(runtimeOf(connection))
  } finally {
    refreshRuntime(connection)
  }
}
export const createSpace = (
  connection: RuntimeConnection,
  label?: string,
  sourceSpaceId?: string,
  referenceWindowId?: string,
) =>
  changing(connection, (runtime) =>
    runtime.createSpace(connection, label, sourceSpaceId, referenceWindowId),
  )
export const renameSpace = (connection: RuntimeConnection, spaceId: string, label: string) =>
  changing(connection, (runtime) => runtime.renameSpace(connection, spaceId, label))
export const closeSpace = (connection: RuntimeConnection, spaceId: string) =>
  changing(connection, (runtime) => runtime.closeSpace(connection, spaceId))
export const createWindow = (
  connection: RuntimeConnection,
  spaceId: string,
  label?: string,
  referenceWindowId?: string,
) =>
  changing(connection, (runtime) =>
    runtime.createWindow(connection, spaceId, label, referenceWindowId),
  )
export const renameWindow = (
  connection: RuntimeConnection,
  spaceId: string,
  windowId: string,
  label: string,
) => changing(connection, (runtime) => runtime.renameWindow(connection, spaceId, windowId, label))
export const closeWindow = (connection: RuntimeConnection, spaceId: string, windowId: string) =>
  changing(connection, (runtime) => runtime.closeWindow(connection, spaceId, windowId))

export async function openTerminal(
  connection: RuntimeConnection,
  spaceId: string,
  windowId: string,
): Promise<TerminalHandle> {
  requireSpace(await runtimeOf(connection).list(connection), spaceId, windowId)
  return runtimeOf(connection).openTerminal(connection, { spaceId, windowId })
}
