// A connection's runtime, whichever it is: its list, spaces, windows and terminals.
import type { RuntimeConnection, Store } from './state.ts'
import type { WindowTransport } from './transport.ts'
import type { CompletionToken } from '../shared/completion.ts'
import { type ProgramStatus } from '../shared/status.ts'
import type { WindowProgress } from '../shared/window-metadata.ts'
import { validateConnection } from './connection-command.ts'
import { readMark } from './sequence.ts'
import { ConnectionOffline } from './connect.ts'
import { machines } from './machine.ts'
import { parseCoreSocket } from './core/endpoint.ts'
import { discoverRuntime } from './runtime-endpoints.ts'
import { parseHerdrSockets } from './herdr/api.ts'
import {
  followRuntime,
  refreshRuntime,
  type FollowListener,
  type Following,
  type StartWatch,
} from './runtime-follow.ts'
import { coreRuntime } from './core/runtime.ts'
import { herdrRuntime } from './herdr/runtime.ts'

export interface PaneSnapshot {
  nativeTerminalAddress?: string
  stateSequence?: number
  completion?: CompletionToken
  id: string
  name: string
  active: boolean
  agent?: string
  terminalTitle?: string
  status: ProgramStatus
}
export interface TerminalSnapshot {
  id: string
  name: string
  status: ProgramStatus
  panes: PaneSnapshot[]
  /** A program's progress report (OSC 9;4), while the window is open in a browser. */
  progress?: WindowProgress
}
export interface SpaceSnapshot {
  id: string
  name: string
  terminals: TerminalSnapshot[]
}
export interface RuntimeSnapshot {
  id: string
  runtime: 'herdr' | 'hc'
  name: string
  status: 'online' | 'offline' | 'disconnected'
  error?: string
  serverVersion?: string
  /** When the read of it began, on the server's clock. */
  readAt: number
  /** The server's sequence when the read began: what is numbered later is newer than this. */
  readSequence: number
  spaces: SpaceSnapshot[]
}
/** What a runtime lists of a connection. */
export type RuntimeListing = Pick<RuntimeSnapshot, 'spaces' | 'serverVersion'>
export interface TerminalHandle {
  connect(cols: number, rows: number): Promise<WindowTransport>
  cleanup(): Promise<void>
}

/** What a terminal's program reported, in Core's words, after waiting on it. */
export interface WaitOutcome {
  /** False on a timeout: a check-in, the terminal is still running. */
  ended: boolean
  reason: string
  status?: string | null
  exit_code?: number | null
}
/**
 * What input to a terminal is given: when to stop, and the last check before it is written. A
 * runtime calls `ready` as it issues the request that types, and nothing before; when it throws,
 * nothing is typed, and once it returned, the input may have been.
 */
export interface InputGate {
  signal: AbortSignal
  ready(): void
}
/**
 * Reads and drives one terminal, as `canvas automation` does, by the terminal's own address (a
 * Core terminal, a herdr pane). Core's `terminal.*` methods are the reference: `caller` pairs a
 * send with the wait that follows it. herdr types at once, and reports no turns (see below).
 */
export interface TerminalControl {
  read(
    connection: RuntimeConnection,
    terminal: string,
    lines: number | undefined,
    signal: AbortSignal,
  ): Promise<{ text: string; complete: boolean }>
  send(
    connection: RuntimeConnection,
    terminal: string,
    text: string,
    options: { caller: string; wait?: boolean; timeout?: number; force?: boolean },
    input: InputGate,
  ): Promise<{ status?: string | null; wait?: WaitOutcome | null }>
  keys(
    connection: RuntimeConnection,
    terminal: string,
    keys: string[],
    options: { caller: string; input: InputGate },
  ): Promise<void>
  wait(
    connection: RuntimeConnection,
    terminal: string,
    options: { caller: string; timeout?: number; output?: string },
    signal: AbortSignal,
  ): Promise<WaitOutcome>
  interrupt(
    connection: RuntimeConnection,
    terminal: string,
    options: { timeout?: number; input: InputGate },
  ): Promise<{ key: string; outcome: string }>
}
/** How long a wait waits when not told, as Core does without configuration. */
export const DEFAULT_WAIT_SECONDS = 180

/** What Canvas does with a connection's runtime. Core is the reference; herdr does what its API allows. */
export interface Runtime {
  control: TerminalControl
  /** The server's version, read through a connection of its own. */
  version(connection: RuntimeConnection, signal?: AbortSignal): Promise<string>
  list(connection: RuntimeConnection): Promise<RuntimeListing>
  /** Reports what `list` would list, whenever it may have changed. */
  watch: StartWatch<RuntimeListing>
  /** The command socket the canvas CLI on the connection talks to. */
  nativeSocket(connection: RuntimeConnection): Promise<string>
  createSpace(
    connection: RuntimeConnection,
    label?: string,
    sourceSpaceId?: string,
    referenceWindowId?: string,
  ): Promise<{ spaceId: string; windowId: string }>
  renameSpace(connection: RuntimeConnection, spaceId: string, label: string): Promise<void>
  /** The windows the close removed. */
  closeSpace(connection: RuntimeConnection, spaceId: string): Promise<string[]>
  createWindow(
    connection: RuntimeConnection,
    spaceId: string,
    label?: string,
    referenceWindowId?: string,
  ): Promise<{ spaceId: string; windowId: string }>
  renameWindow(
    connection: RuntimeConnection,
    spaceId: string,
    windowId: string,
    label: string,
  ): Promise<void>
  closeWindow(connection: RuntimeConnection, spaceId: string, windowId: string): Promise<void>
  openTerminal(
    connection: RuntimeConnection,
    target: { spaceId: string; windowId: string },
  ): Promise<TerminalHandle>
}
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

// A failed listing has no opinion on the directory. A superseded one cannot create
// identities or undo a more recent close.
export function topology(
  store: Store,
  runtime: RuntimeConnection,
  listing: RuntimeSnapshot,
): RuntimeSnapshot {
  const available = listing.status === 'online' && !listing.error
  const directory = store.reconcileDirectory(
    runtime,
    available ? listing.spaces : undefined,
    listing.readAt,
  )
  if (!directory) {
    return {
      ...listing,
      ...(available ? { status: 'offline' as const, error: 'Superseded terminal listing' } : {}),
      spaces: store.directory(runtime.id).map((space) => ({
        id: space.id,
        name: space.name,
        terminals: space.terminals.map(({ id, name }) => ({
          id,
          name,
          status: 'unknown',
          panes: [],
        })),
      })),
    }
  }
  const spaces = listing.spaces.map((space, i) => ({
    ...space,
    terminals: space.terminals.map((tab, j) => ({ ...tab, id: directory[i]!.terminals[j]!.id })),
  }))
  const terminals = spaces.flatMap((space) => space.terminals)
  store.automation.observe(
    { runtimeId: runtime.id },
    {
      windows: new Set(terminals.map((t) => t.id)),
      panes: new Set(
        terminals.flatMap((t) => t.panes.flatMap((p) => paneAddress(runtime, p) ?? [])),
      ),
    },
    listing.readSequence,
  )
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

async function requireSpace(
  connection: RuntimeConnection,
  spaceId: string,
  windowId?: string,
): Promise<SpaceSnapshot> {
  let snapshot: RuntimeListing
  try {
    snapshot = await runtimeOf(connection).list(connection)
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : 'Connection is offline')
  }
  const space = snapshot.spaces.find((s) => s.id === spaceId)
  if (!space) throw new Error('Space no longer exists; refresh the overview')
  if (windowId && !space.terminals.some((w) => w.id === windowId))
    throw new Error('Window no longer belongs to this space; refresh the overview')
  return space
}

/** The runtime's control of its terminals; a pane is addressed as that runtime names it. */
export function terminalControl(connection: RuntimeConnection): TerminalControl {
  validateConnection(connection)
  return runtimeOf(connection).control
}
/** The address a runtime gives a pane: Core's terminal, or herdr's pane. */
export const paneAddress = (connection: RuntimeConnection, pane: PaneSnapshot) =>
  connection.runtime === 'hc' ? pane.nativeTerminalAddress : pane.id

export async function nativeSocketForRuntime(connection: RuntimeConnection): Promise<string> {
  validateConnection(connection)
  return runtimeOf(connection).nativeSocket(connection)
}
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
  await requireSpace(connection, spaceId, windowId)
  return runtimeOf(connection).openTerminal(connection, { spaceId, windowId })
}
