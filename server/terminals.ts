// Every live window: which are open, opening and closing them, and what crosses windows, such as
// notices and the listing. One window and its browsers are live-terminal.ts.
import type { CompletionReads } from './completion-reads.ts'
import type { PaneAction, PaneContext, PanePoint, PaneRef } from '../shared/pane-context.ts'
import type { TerminalChannel } from './terminal-channels.ts'
import { connectionKey, type RuntimeConnection } from './model.ts'
import { RequestError } from './errors.ts'
import type { Store } from './state.ts'
import { openTerminal, snapshot, topology } from './runtimes.ts'
import type { Size } from './geometry.ts'
import type { WindowTransport } from './transport.ts'
import { Events, type Subscribable } from './channels.ts'
import { LiveTerminal, type WindowState } from './live-terminal.ts'
import type { PasteSegment } from '../shared/paste.ts'
import { NotificationIntake } from './notification-intake.ts'
import type { WindowProgress } from '../shared/window-metadata.ts'
import type { CanvasNotification } from '../shared/notification.ts'

export class TerminalManager {
  entries = new Map<string, Promise<LiveTerminal>>()
  private readonly creating = new Map<
    string,
    { runtimeId: string; connectionId: string; controller: AbortController }
  >()
  private readonly live = new Set<LiveTerminal>()
  private stopped = false
  /** The Connections and Runtimes whose windows are closing. */
  private readonly closing = new Set<string>()
  private readonly intake: NotificationIntake
  /** Each window as it opens, whoever opened it. */
  readonly opened = new Events<LiveTerminal>()
  /** Connections whose open windows changed what Canvas adds to their listing. */
  readonly listingChanges = new Events<string>()
  private readonly states: WindowState[] = []
  private readonly store
  private readonly reads
  private readonly normalSize

  constructor(options: {
    store: Store
    reads: CompletionReads
    /** The grid a window has while no browser maximizes it. */
    normalSize(terminalId: string): Size
  }) {
    const { store, reads, normalSize } = options
    this.store = store
    this.reads = reads
    this.normalSize = normalSize
    this.intake = new NotificationIntake(
      (runtimeId, nativeTabId) => store.directory.idOf(runtimeId, nativeTabId),
      reads,
      (connection) => this.owner(connection),
      (connectionId, runtimeId) =>
        !this.stopped &&
        !this.closing.has(connectionId) &&
        (runtimeId === undefined || !this.closing.has(runtimeId)),
    )
  }
  /** Refuses a window whose Connection, Runtime or server is closing. */
  private assertOpenable(connection: RuntimeConnection) {
    if (
      this.stopped ||
      this.closing.has(connection.connectionId) ||
      this.closing.has(connection.id)
    )
      throw new RequestError(503, 'Terminal service is closing')
  }
  /** Native and program notifications to show, each once. */
  get notifications(): Subscribable<CanvasNotification> {
    return this.intake.notifications
  }
  /** A notice Canvas itself raises, told to every browser as one. */
  announce(notification: Omit<CanvasNotification, 'id'>) {
    this.intake.announce(notification)
  }
  /** The progress of a runtime's open windows, by window. */
  progress(runtimeId: string): Map<string, WindowProgress> {
    const result = new Map<string, WindowProgress>()
    for (const terminal of this.live)
      if (!terminal.closed && terminal.runtimeId === runtimeId && terminal.progress)
        result.set(terminal.terminalId, terminal.progress)
    return result
  }
  /** An open window's name now; a write's provenance records it. */
  windowName(terminalId: string): string | undefined {
    for (const terminal of this.live)
      if (!terminal.closed && terminal.terminalId === terminalId) return terminal.name
  }
  /** The connection's open window that takes in its notices and completion state. */
  private owner(connection: RuntimeConnection) {
    const key = connectionKey(connection)
    return [...this.live].find(
      (terminal) =>
        !terminal.closed &&
        terminal.connectionId === connection.connectionId &&
        terminal.runtimeId === connection.id &&
        terminal.connectionKey === key,
    )
  }
  expanded(terminalId: string) {
    return this.live.values().some((t) => t.terminalId === terminalId && !t.closed && t.expanded)
  }
  refreshNormalSizes() {
    if (this.stopped) return
    for (const terminal of this.live) terminal.setNormalSize(this.normalSize(terminal.terminalId))
  }
  async connect(terminalId: string, ws: TerminalChannel) {
    const terminal = await this.open(terminalId)
    terminal.join(ws)
    // A channel that could not join leaves the window as unwatched as before.
    terminal.closeWhenUnwatched()
  }
  /**
   * Window state every viewer holds, such as its capture, recording or takeover. Each is sent to a
   * browser as it joins the window, in the order given here.
   */
  windowState(state: WindowState) {
    this.states.push(state)
  }
  /** Whether a window state leaves people only reading the window. */
  private locked(terminalId: string) {
    return this.states.some((state) => state.locksInput?.(terminalId))
  }
  /**
   * A window's state changed: its normal size, which a state may change (a capture's toolbar),
   * is read again, and every browser on it is told, later ones on joining, with whether they may
   * type when that changed.
   */
  async publish(terminalId: string, message: object) {
    const terminal = await this.entry(terminalId)
    if (!terminal) return
    terminal.setNormalSize(this.normalSize(terminal.terminalId))
    terminal.publishState(message)
  }
  /**
   * The window's live terminal, opened with no browser if it was not open. It closes once nothing
   * shows or holds it (LiveTerminal.hold).
   */
  async open(terminalId: string): Promise<LiveTerminal> {
    const { runtimeId, nativeTabId, nativeSpaceId } = this.store.directory.require(terminalId)
    const { runtime: connection } = this.store.requireRuntime(runtimeId)
    this.assertOpenable(connection)
    if (!this.entries.has(terminalId)) {
      if (this.entries.size >= 100)
        throw new RequestError(400, 'At most 100 active terminal windows are supported')
      const controller = new AbortController()
      this.creating.set(terminalId, {
        runtimeId: connection.id,
        connectionId: connection.connectionId,
        controller,
      })
      const creating = this.create(
        terminalId,
        connection,
        nativeSpaceId,
        nativeTabId,
        controller.signal,
      )
      this.entries.set(terminalId, creating)
      creating
        .catch(() => {
          if (this.entries.get(terminalId) === creating) this.entries.delete(terminalId)
        })
        .finally(() => {
          if (this.creating.get(terminalId)?.controller === controller)
            this.creating.delete(terminalId)
        })
    }
    const terminal = await this.entries.get(terminalId)!
    this.assertOpenable(connection)
    this.store.directory.require(terminalId)
    if (terminal.closed) throw new RequestError(409, 'Terminal is detaching; reconnect in a moment')
    if (terminal.connectionKey !== connectionKey(connection))
      throw new RequestError(409, 'Terminal connection changed')
    terminal.closeWhenUnwatched()
    return terminal
  }
  private async create(
    terminalId: string,
    connection: RuntimeConnection,
    nativeSpaceId: string,
    nativeTabId: string,
    signal: AbortSignal,
  ) {
    const handle = await openTerminal(connection, nativeSpaceId, nativeTabId).catch(
      async (error) => {
        // A recorder may be the only viewer. Confirm a missing tab even without an active watch.
        if (!signal.aborted && !this.stopped && this.store.directory.find(terminalId))
          topology(this.store, connection, await snapshot(connection))
        throw error
      },
    )
    let transport: WindowTransport | undefined
    try {
      if (signal.aborted) throw new RequestError(503, 'Runtime is unavailable')
      const { cols, rows } = this.normalSize(terminalId)
      transport = await handle.connect(cols, rows)
      if (signal.aborted) throw new RequestError(503, 'Runtime is unavailable')
      this.assertOpenable(connection)
      this.store.directory.require(terminalId)
      const terminal = new LiveTerminal({
        connection,
        terminalId,
        nativeTabId,
        handle,
        proc: transport,
        size: { cols, rows },
        reads: this.reads,
        onClose: () => {
          this.entries.delete(terminalId)
          this.live.delete(terminal)
          this.intake.observe(terminal.runtime)
          this.listingChanges.emit(connection.connectionId)
        },
        onRemoved: () => this.store.directory.remove(terminalId),
        states: this.states,
        onReadFocus: () => this.store.canvases.markWindowRead(terminalId),
      })
      this.live.add(terminal)
      this.opened.emit(terminal)
      // A card/font edit may have committed while the native socket opened.
      terminal.setNormalSize(this.normalSize(terminalId))
      transport.snapshots.subscribe(() => {
        if (this.owner(terminal.runtime) === terminal) this.intake.observe(terminal.runtime)
      })
      transport.notifications.subscribe((notification) =>
        this.intake.receive(terminal.runtime, terminal, notification),
      )
      let progress = JSON.stringify(terminal.progress)
      transport.metadata.subscribe(() => {
        const next = JSON.stringify(terminal.progress)
        if (next === progress) return
        progress = next
        this.listingChanges.emit(connection.connectionId)
      })
      return terminal
    } catch (error) {
      transport?.kill()
      await handle.cleanup()
      throw error
    }
  }
  /** The window's live terminal, once it has opened; undefined if it is not open or failed. */
  private async entry(terminalId: string) {
    return this.entries.get(terminalId)?.catch(() => undefined)
  }
  /** The channel of the browser in control of the window, and whether it still is. */
  async recipient(terminalId: string) {
    const terminal = await this.entry(terminalId)
    const channel = terminal?.recipient()
    return channel && { channel, isCurrent: () => terminal!.recipient() === channel }
  }
  async paneMap(terminalId: string) {
    return (await this.paneClient(terminalId)).paneMap()
  }
  async workingDirectory(terminalId: string, pane?: PaneRef) {
    return (await this.paneClient(terminalId)).workingDirectory(pane)
  }
  private async paneClient(terminalId: string) {
    const terminal = await this.entry(terminalId)
    if (
      !terminal ||
      terminal.closed ||
      !terminal.clients.size ||
      !this.store.directory.find(terminalId)
    )
      throw new RequestError(409, 'Open this window first')
    return terminal.proc
  }
  async paneContext(terminalId: string, point: PanePoint) {
    return (await this.paneClient(terminalId)).paneContext(point)
  }
  async paneAction(
    terminalId: string,
    context: PaneContext,
    action: PaneAction,
    authorized: () => boolean,
  ) {
    // A person changes the window's panes only while no session holds it, like its input.
    const allowed = () => authorized() && !this.locked(terminalId)
    if (!allowed()) throw new RequestError(409, 'takenOver')
    return (await this.paneClient(terminalId)).paneAction(context, action, allowed)
  }
  async captureFilePaste(terminalId: string, ws: TerminalChannel) {
    return (await this.entry(terminalId))?.captureFilePaste(ws)
  }
  /** Pastes text into an open window through its paced input. */
  async paste(terminalId: string, segments: readonly PasteSegment[]) {
    const terminal = await this.entry(terminalId)
    if (!terminal || terminal.closed) throw new RequestError(409, 'Open this window first')
    await terminal.paste(segments)
  }
  /** Aborts any in-flight terminal opens for a runtime that went offline or disconnected. */
  abortRuntime(runtimeId: string) {
    for (const entry of this.creating.values())
      if (entry.runtimeId === runtimeId) entry.controller.abort()
  }
  /** Aborts any in-flight terminal opens for a connection whose host link dropped. */
  abortConnection(connectionId: string) {
    for (const entry of this.creating.values())
      if (entry.connectionId === connectionId) entry.controller.abort()
  }
  /** Closes a Runtime's windows, and opens none of them until `afterClose` is done. */
  async closeRuntime(runtimeId: string, afterClose?: () => void | Promise<void>) {
    if (this.closing.has(runtimeId)) throw new RequestError(409, 'Runtime is already changing')
    this.abortRuntime(runtimeId)
    this.intake.forgetRuntime(runtimeId)
    await this.retire(runtimeId, (terminal) => terminal.runtimeId === runtimeId, afterClose)
  }
  /** Closes a Connection's windows, and opens none of them until `afterClose` is done. */
  async closeConnection(connectionId: string, afterClose?: () => void | Promise<void>) {
    if (this.closing.has(connectionId))
      throw new RequestError(409, 'Connection is already changing')
    this.abortConnection(connectionId)
    this.intake.forget(connectionId)
    await this.retire(
      connectionId,
      (terminal) => terminal.connectionId === connectionId,
      afterClose,
    )
  }
  private async retire(
    owner: string,
    match: (terminal: LiveTerminal) => boolean,
    afterClose?: () => void | Promise<void>,
  ) {
    this.closing.add(owner)
    try {
      await this.closeWindows(match)
      await afterClose?.()
    } finally {
      this.closing.delete(owner)
    }
  }
  private async closeWindows(match: (terminal: LiveTerminal) => boolean) {
    await Promise.all(
      [...this.entries.values()].map(async (opening) => {
        const terminal = await opening.catch(() => undefined)
        if (terminal && match(terminal)) await terminal.close()
      }),
    )
  }
  async closeAll() {
    this.stopped = true
    for (const entry of this.creating.values()) entry.controller.abort()
    this.intake[Symbol.dispose]()
    await this.closeWindows(() => true)
  }
}
