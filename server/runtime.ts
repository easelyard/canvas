// What Canvas asks of a runtime, and what it lists: Core and herdr each implement it.
import { RequestError } from './errors.ts'
import type { RuntimeConnection } from './model.ts'
import type { StartWatch } from './runtime-follow.ts'
import type { WindowTransport } from './transport.ts'
import type { CompletionToken } from '../shared/completion.ts'
import type { ProgramStatus, RuntimeStatus } from '../shared/status.ts'
import type { WindowProgress } from '../shared/window-metadata.ts'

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
  status: RuntimeStatus
  error?: string
  serverVersion?: string
  /** When the read of it began, on the server's clock. */
  readAt: number
  /** The server's sequence when the read began: what is numbered later is newer than this. */
  readSequence: number
  /** The server's sequence when this state was published: the newer revision wins. */
  revision: number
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

/** The listing's space, which must still have the window when one is named. */
export function requireSpace(
  { spaces }: RuntimeListing,
  spaceId: string,
  windowId?: string,
): SpaceSnapshot {
  const space = spaces.find((space) => space.id === spaceId)
  if (!space) throw new RequestError(409, 'Space no longer exists; refresh the overview')
  if (windowId && !space.terminals.some((window) => window.id === windowId))
    throw new RequestError(409, 'Window no longer belongs to this space; refresh the overview')
  return space
}
