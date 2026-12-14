// The window channel: what one browser exchanges with one herdr window. A browser tab has one
// socket, and a channel on it for each window it shows (terminal-channels.ts).
//
// The server's herdr client is the only terminal client; the browser mirrors its screen and
// sends input. Binary messages are cell messages (shared/cell-wire.ts); text messages are JSON.
//
// Cells, server to browser:
// - The window counts the grids its client has shown; that count is the revision. A FRAME or
//   PATCH carries the revision it brings the browser to, and a PATCH names as `base` the
//   revision of the previous cell message on this channel. Revisions may skip: a browser is
//   brought to the latest grid, never through the ones in between.
// - A FRAME is sent when the browser has nothing to patch: on joining, on becoming visible
//   again, when a maximized view it did not own is released, when the grid changes size, and
//   when the stream's style or link table has outgrown its limit. Otherwise changed rows and
//   the cursor travel as a PATCH; an unchanged grid sends nothing.
// - The grid size is the FRAME's. After a size change no cells are sent until the client
//   shows a grid of the new size. There is no separate reset or resize message.
// - One screen update (cells, images or both) is in flight per channel. When its last message
//   drains, the next update sends the latest screen, skipping intermediate redraws.
// - A browser that is hidden, or covered by another browser's maximized view, gets no cells
//   or clipboard. `presentation` tells it which.
// - A browser that cannot apply a cell message has lost the stream: it closes the channel and
//   opens another.
//
// Views:
// - A page's view of the window outlives its channels. A later channel of the view replaces
//   the one before, which closes: what still arrives on that one is dropped. Input control
//   goes to the new channel, and so does the maximized size if the view is still maximized.
// - `resume` is the first message of a channel that joined: how far the view's messages were
//   taken, or null when the window does not know the view. A browser sends again only what
//   came after that, and nothing if it is null: lost, never done twice.
//
// JSON, server to browser:
//   resume            { taken }
//   status            { status: 'connecting' } | { status: 'connected', readOnly } |
//                     { status: 'error', error } | { status: 'removed' | 'closed' }; the server
//                     closes the channel after the last three
//   presentation      { maximized, owned, token?, lease? }; after the FRAME when a view resumes
//   focus-resize      { active, owned, token?, reason? }, the maximized viewport lease
//   pane-focus        { paneId }
//   metadata          { window, at }, `at` when it was published on the server's clock
//   mouse-areas       { areas }, where the window's programs take the mouse (MouseArea[]);
//                     sent when it changes, and on joining when any program takes it
//   completion-frame  { generation, focusedPaneId, layout, panes }; follows the cell message
//                     that painted it, when it differs from the one the browser holds
//   graphics          { graphics: { images, placements } }; follows cells, and is resent on join
//   capture           { capture }
//   clipboard         { data }, base64 text copied by a pane or a selection
//   bell              the window rang; sent only to the browser controlling its input
//   pong              { id }
//
// JSON, browser to server:
//   input             { data }, bytes for a terminal whose modes are fixed:
//                     application cursor keys, bracketed paste, any-event mouse tracking with
//                     SGR cell coordinates, focus reports
//   focus             take input control
//   view-visible      { visible, focused? }
//   focus-resize-begin | -update { token, cols, rows }, focus-resize-end { token }
//   presentation-cancel { lease }, the maximization a peer saw, which no other has the number of
//   completion-fence  { generation }, completion-read { generation, paneId, bootId, sequence }
//   ping              { id }
//
// Uploads and downloads put their own JSON messages on this channel (uploads.ts, open-download.ts).
import { CompletionReads } from './completion-reads.ts'
import type { PaneAction, PaneContext, PanePoint } from '../shared/pane-context.ts'
import { sameCompletion, type CompletionToken } from '../shared/completion.ts'
import type { TerminalGraphics } from '../shared/terminal-graphics.ts'
import type { TerminalChannel } from './terminal-channels.ts'
import { connectionKey, type RuntimeConnection } from './state.ts'
import { openTerminal } from './runtimes.ts'
import { GeometryController, type Size } from './geometry.ts'
import { serverTime } from './server-time.ts'
import { warn } from './log.ts'
import { logIdentifier } from '../shared/log-line.ts'
import type { WindowTransport } from './transport.ts'
import { Events, type Subscribable } from './channels.ts'
import { NotificationIntake } from './notification-intake.ts'
import type { FrameData } from './herdr/wire.ts'
import { GridEncoder } from './cell-grid.ts'
import { isFrame } from '../shared/cell-wire.ts'
import type { WindowMetadata, WindowProgress } from '../shared/window-metadata.ts'
import type { CanvasNotification } from '../shared/notification.ts'
import { bracketedPaste, type PasteSegment } from '../shared/paste.ts'
import { defaultTerminalCell } from '../shared/settings.ts'
import { defaultWindowSize, normalTerminalGrid } from '../shared/window-size.ts'
export type TerminalTarget = {
  runtimeId: string
  spaceId: string
  windowId: string
}
// Agents may read a pasted attachment path asynchronously and insert its
// placeholder later. Following text waits until the screen has stayed quiet.
export const PASTE_SETTLE_QUIET_MS = 500
export const PASTE_SETTLE_LIMIT_MS = 2_000
// One paste never holds keyboard input or its upload request much longer.
export const PASTE_TOTAL_LIMIT_MS = 10_000
const clamp = (n: unknown, min: number, max: number, fallback: number) =>
  typeof n === 'number' && Number.isFinite(n)
    ? Math.min(max, Math.max(min, Math.round(n)))
    : fallback
function json(ws: TerminalChannel, data: object) {
  ws.send(data)
}
/** A page's view of the window, whichever channel carries it now. */
interface ViewRecord {
  channel: TerminalChannel
}
/** Views remembered beyond those connected; a forgotten one resumes as unknown. */
const MAX_KNOWN_VIEWS = 256
/** One browser on the window: what it reported, and what it has been sent. */
interface View {
  record: ViewRecord
  encoder: GridEncoder
  /** The browser paints this window; otherwise it is owed a FRAME when it next does. */
  shown: boolean
  /** The browser does not show the window at all. */
  hidden: boolean
  /** The window holds the browser's read focus. */
  focused: boolean
  /** A screen update is still on its way out. */
  sending: boolean
  /** Metadata is on its way out; `due` when newer came meanwhile, which follows it. */
  metadata?: { due: boolean }
  /** The completion frame, then the presentation, follow the next cell message. */
  frameDue: boolean
  presentationDue: boolean
  sentGraphics?: TerminalGraphics
  /** The completion frame its reads refer to, cleared while the browser cannot be showing it. */
  sentFrame?: WindowMetadata
  /** The completion frame message the browser holds, which a FRAME makes it drop. */
  heldFrame?: string
  /** Its last completion fence, and the one still waiting for its frame. */
  readGeneration: number
  pendingFence?: number
}
/** What a live terminal is opened with. */
export interface LiveTerminalOptions {
  connection: RuntimeConnection
  target: TerminalTarget
  handle: Awaited<ReturnType<typeof openTerminal>>
  proc: WindowTransport
  size: Size
  reads?: CompletionReads
  /** The window is closed and its connections released. */
  onClose(): void
  /** A native snapshot confirmed the window is gone. */
  onRemoved?(): void
  /** Window state every viewer holds, such as its capture, recording or takeover. */
  states?: readonly WindowState[]
  /** A browser started reading the window. */
  onReadFocus?(): void
}
/**
 * State of a window every viewer holds, the server's and the same for every browser, such as its
 * capture, recording or takeover.
 */
export interface WindowState {
  /** What a browser holds of it, sent to each as it joins the window. */
  message(runtimeId: string, windowId: string): object
  /** Whether people may only read the window while it holds, as during a session's takeover. */
  locksInput?(runtimeId: string, windowId: string): boolean
}
/** How long a window no browser shows stays open, as its connection's watch does. */
const IDLE_MS = 20_000
/** The key `TerminalManager.entries` holds one runtime's window under. */
export const terminalKey = (runtimeId: string, windowId: string) =>
  JSON.stringify([runtimeId, windowId])

export class LiveTerminal {
  /** Every browser channel on the window. */
  readonly clients = new Map<TerminalChannel, View>()
  /** The grid the herdr client shows; absent until it shows one of the current size. */
  grid?: FrameData
  private graphics?: TerminalGraphics
  /** A count of the grids the client has shown. */
  private revision = 0
  private readonly known = new Map<string, ViewRecord>()
  private maximized?: {
    owner: TerminalChannel
    view: ViewRecord
    token: string
    lease: number
    releasing?: boolean
    /** It passed to a new channel of its view, whose first request renames it. */
    handedOver?: boolean
  }
  private presentationRevision = 0
  private focusedPaneId?: string
  private metadata?: WindowMetadata
  private metadataAt = 0
  private bellQueued = false
  private rawMetadata?: WindowMetadata
  private frame?: WindowMetadata
  /** Where the window's programs take the mouse, as last sent. */
  private mouseAreas = '[]'
  /** The window's subscriptions, disposed when it closes. */
  private readonly owned = new DisposableStack()
  private outputWaiters = new Set<() => void>()
  // Keyboard input typed during a paced paste follows the complete paste.
  private pasting?: Promise<void>
  controller?: TerminalChannel
  private downloadController?: TerminalChannel
  private idle?: ReturnType<typeof setTimeout>
  /**
   * What keeps the window open with no browser on it, such as a recording: each holder hears
   * whether the window was removed when it closes. Until 0.7.0 only windows a browser showed
   * were emulated and composed here; a held window is too, with no viewer at all.
   */
  private readonly holders = new Set<(removed: boolean) => void>()
  /** Everything written into the window, by any browser or paste, as it was written. */
  readonly written = new Events<string>()
  /** A view keeps its size over its channels, so the owner is the view. */
  geometry: GeometryController<ViewRecord>
  closing?: Promise<void>
  closed = false
  cols: number
  rows: number
  private normalSize: Size
  readonly connectionId: string
  readonly runtimeId: string
  readonly runtime: RuntimeConnection
  readonly connectionKey: string
  readonly spaceId: string
  readonly windowId: string
  readonly proc: WindowTransport
  private readonly reads?: CompletionReads
  private readonly options

  constructor(options: LiveTerminalOptions) {
    this.options = options
    const { connection, target, proc, reads } = options,
      { cols, rows } = options.size
    this.connectionId = connection.connectionId
    this.runtimeId = target.runtimeId
    this.runtime = connection
    this.connectionKey = connectionKey(connection)
    this.spaceId = target.spaceId
    this.windowId = target.windowId
    this.proc = proc
    this.reads = reads
    this.cols = cols
    this.rows = rows
    this.normalSize = { cols, rows }
    this.geometry = new GeometryController(
      { cols, rows },
      (size) => this.adoptGeometry(size),
      (reason) => {
        for (const ws of this.clients.keys())
          json(ws, {
            ...this.geometry.state(this.clients.get(ws)!.record),
            ...(reason ? { reason } : {}),
          })
      },
      () => {
        void this.close()
      },
    )
    // Closing disposes these, so none of them runs for a closed window.
    const { owned } = this
    owned.use(
      proc.paneFocus.subscribe((paneId) => {
        if (this.focusedPaneId === paneId) return
        this.focusedPaneId = paneId
        for (const ws of this.clients.keys()) json(ws, { type: 'pane-focus', paneId })
      }),
    )
    if (reads)
      owned.use(
        reads.changes.subscribe((connectionId) => {
          if (connectionId === this.connectionId) this.publishMetadata()
        }),
      )
    owned.use(
      proc.metadata.subscribe((metadata) => {
        this.rawMetadata = metadata
        this.publishMetadata()
      }),
    )
    owned.use(
      proc.screen.subscribe(({ grid, mouse, graphics }) => {
        const areas = JSON.stringify(mouse)
        if (areas !== this.mouseAreas) {
          this.mouseAreas = areas
          for (const ws of this.clients.keys()) this.sendMouseAreas(ws)
        }
        for (const waiter of this.outputWaiters) waiter()
        this.grid = grid
        this.revision++
        this.graphics = graphics
        for (const ws of this.clients.keys()) this.pump(ws)
      }),
    )
    owned.use(
      proc.painted.subscribe((frame) => {
        this.frame = frame
        for (const [ws, view] of this.clients)
          if (view.pendingFence === undefined && this.canRender(ws)) {
            view.frameDue = true
            this.pump(ws)
          }
      }),
    )
    owned.use(
      proc.copies.subscribe((data) => {
        for (const ws of this.clients.keys())
          if (this.canRender(ws)) json(ws, { type: 'clipboard', data })
      }),
    )
    // An agent that reports its state says when it needs you; its bell would say it again. herdr
    // names no pane, so there any agent in the window counts. Bells written together ring once, in
    // one place: the browser at the keyboard, as herdr rings only its foreground client.
    owned.use(
      proc.bells.subscribe((paneId) => {
        if (this.bellQueued || this.agentReports(paneId)) return
        this.bellQueued = true
        queueMicrotask(() => {
          this.bellQueued = false
          const ws = this.controller
          if (!this.closed && ws && this.clients.has(ws) && this.canRender(ws))
            json(ws, { type: 'bell' })
        })
      }),
    )
    owned.use(proc.exit.subscribe((event) => void this.close(event.reason)))
  }
  /** The progress the window's programs report, as its terminal last published it. */
  get progress() {
    return this.rawMetadata?.progress
  }
  /** The window's name, as its terminal last published it. */
  get name() {
    return this.rawMetadata?.name
  }
  /** Whether an agent reports its state in the pane, or in any pane when none is named. */
  agentReports(paneId?: string) {
    return !!this.metadata?.panes.some(
      (pane) => (paneId === undefined || pane.id === paneId) && pane.status !== 'unknown',
    )
  }
  private publishMetadata() {
    if (this.closed || !this.rawMetadata) return
    this.metadata = this.reads?.project(this.runtime, this.rawMetadata) || this.rawMetadata
    this.metadataAt = serverTime()
    for (const ws of this.clients.keys()) this.sendMetadata(ws)
  }
  /**
   * Like cells, a browser has at most one metadata message in flight; the current metadata
   * follows it, so a slow socket skips the states in between.
   */
  private sendMetadata(ws: TerminalChannel) {
    const view = this.clients.get(ws)
    if (!this.metadata || !view) return
    if (view.metadata) {
      view.metadata.due = true
      return
    }
    const sending = (view.metadata = { due: false })
    ws.send({ type: 'metadata', window: this.metadata, at: this.metadataAt }, () => {
      view.metadata = undefined
      if (sending.due && !this.closed) this.sendMetadata(ws)
    })
  }
  private sendMouseAreas(ws: TerminalChannel) {
    json(ws, { type: 'mouse-areas', areas: JSON.parse(this.mouseAreas) })
  }
  private publishFrame(ws: TerminalChannel, view: View) {
    if (!this.frame || view.pendingFence !== undefined) return
    const frame = this.reads?.project(this.runtime, this.frame) || this.frame
    const message = {
      type: 'completion-frame',
      generation: view.readGeneration,
      focusedPaneId: frame.panes.find((pane) => pane.active)?.id,
      layout: frame.layout,
      panes: frame.panes.map((pane) => ({
        id: pane.id,
        ...(pane.completion ? { completion: pane.completion } : {}),
      })),
    }
    // Each paint publishes a frame; one the browser already holds is not sent again.
    view.sentFrame = frame
    const text = JSON.stringify(message)
    if (text === view.heldFrame) return
    view.heldFrame = text
    json(ws, message)
  }
  /** Send cells before their image placements. The last write gates the whole update. */
  private pump(ws: TerminalChannel) {
    const view = this.clients.get(ws)
    if (!view || view.sending || !this.grid || ws.readyState !== 1 || !this.canRender(ws)) return
    const cells = view.encoder.encode(this.grid, this.revision)
    if (cells && isFrame(cells)) view.heldFrame = undefined
    let last: object | undefined = cells
    const scene = this.graphics
    if (view.sentGraphics !== scene) {
      if (cells) ws.send(cells)
      const known = new Set(view.sentGraphics?.images.map((image) => image.id))
      last = {
        type: 'graphics',
        graphics: scene && {
          placements: scene.placements,
          images: scene.images.filter((image) => !known.has(image.id)),
        },
      }
      view.sentGraphics = scene
    }
    if (last) {
      view.sending = true
      ws.send(last, () => {
        view.sending = false
        if (!this.closed) this.pump(ws)
      })
    }
    if (view.frameDue) {
      view.frameDue = false
      this.publishFrame(ws, view)
    }
    if (view.presentationDue) {
      view.presentationDue = false
      this.presentation(ws)
    }
  }
  private canRender(ws: TerminalChannel) {
    const view = this.clients.get(ws)
    return (
      !!view &&
      !view.hidden &&
      view.shown &&
      (!this.maximized || (!this.maximized.releasing && this.maximized.owner === ws))
    )
  }
  downloadRecipient(): TerminalChannel | undefined {
    const ws = this.downloadController
    return ws &&
      ws === this.controller &&
      ws.readyState === 1 &&
      this.clients.has(ws) &&
      (!this.maximized || this.maximized.owner === ws)
      ? ws
      : undefined
  }
  captureFilePaste(
    ws: TerminalChannel,
  ): ((segments: readonly PasteSegment[]) => Promise<void>) | undefined {
    if (this.locked) throw new Error('takenOver')
    if (
      this.closed ||
      this.controller !== ws ||
      !this.clients.has(ws) ||
      ws.readyState !== 1 ||
      (this.maximized && this.maximized.owner !== ws)
    )
      return
    // A file drop authorizes this window at its start. Canvas navigation and
    // native pane selection do not redirect its eventual paste.
    return (segments) => {
      if (this.locked) return Promise.reject(new Error('takenOver'))
      const paste = this.writePaste(segments)
      this.holdInput(paste)
      return paste
    }
  }
  private holdInput(operation: Promise<unknown>) {
    const held = (this.pasting = operation.then(
      () => {},
      () => {},
    ))
    void held.finally(() => {
      if (this.pasting === held) this.pasting = undefined
    })
  }
  private async writePaste(segments: readonly PasteSegment[]) {
    const deadline = Date.now() + PASTE_TOTAL_LIMIT_MS
    for (const [index, segment] of segments.entries()) {
      if (this.closed) throw new Error('windowClosed')
      // A session may take the window over between two segments: the rest is not typed.
      if (this.locked) throw new Error('takenOver')
      const pace =
        segment.file && index < segments.length - 1
          ? Math.min(PASTE_SETTLE_LIMIT_MS, deadline - Date.now())
          : 0
      const settled = pace > 0 ? this.outputSettled(pace) : undefined
      // The surface the input router reads always has bracketed paste on.
      this.write(bracketedPaste(segment.text))
      await settled
    }
  }
  /** Resolves after output follows by a quiet interval, or after the bounded limit. */
  private outputSettled(limitMs: number) {
    return new Promise<void>((resolve) => {
      let quiet: ReturnType<typeof setTimeout> | undefined
      const done = () => {
        clearTimeout(quiet)
        clearTimeout(limit)
        this.outputWaiters.delete(output)
        resolve()
      }
      const output = () => {
        clearTimeout(quiet)
        if (this.closed) done()
        else quiet = setTimeout(done, PASTE_SETTLE_QUIET_MS)
      }
      const limit = setTimeout(done, limitMs)
      this.outputWaiters.add(output)
    })
  }
  private presentation(ws: TerminalChannel) {
    json(ws, {
      type: 'presentation',
      maximized: !!this.maximized,
      owned: this.maximized?.owner === ws,
      ...(this.maximized ? { token: this.maximized.token, lease: this.maximized.lease } : {}),
    })
  }
  private snapshot(ws: TerminalChannel) {
    const view = this.clients.get(ws)
    if (this.closed || !view || ws.readyState !== 1) return
    json(ws, { type: 'pane-focus', paneId: this.focusedPaneId })
    if (
      view.hidden ||
      (this.maximized && (this.maximized.releasing || this.maximized.owner !== ws))
    ) {
      this.pause(ws)
      this.presentation(ws)
      return
    }
    view.shown = true
    view.sentFrame = undefined
    view.frameDue = true
    view.presentationDue = true
    this.pump(ws)
  }
  /** Stops cell traffic to a browser and forgets what it was sent. */
  private pause(ws: TerminalChannel) {
    const view = this.clients.get(ws)
    if (!view) return
    view.shown = false
    view.frameDue = false
    view.presentationDue = false
    view.encoder.reset()
  }
  private resume() {
    for (const ws of this.clients.keys()) if (!this.clients.get(ws)!.shown) this.snapshot(ws)
  }
  private maximize(ws: TerminalChannel, token: string) {
    this.presentationRevision++
    this.maximized = {
      owner: ws,
      view: this.clients.get(ws)!.record,
      token,
      lease: this.presentationRevision,
    }
    this.controller = ws
    this.downloadController = ws
    for (const client of this.clients.keys()) {
      if (client !== ws) {
        this.pause(client)
        this.presentation(client)
      } else if (this.clients.get(client)!.shown) this.presentation(client)
    }
    this.status()
    this.resume()
  }
  private async releaseMaximized(ws: TerminalChannel, token?: string) {
    const current = this.maximized
    if (
      !current ||
      current.releasing ||
      current.owner !== ws ||
      (token !== undefined && token !== current.token)
    )
      return
    current.releasing = true
    this.presentationRevision++
    // Keep every view paused until viewport restoration completes.
    // A new owner can take over while it is queued; snapshots
    // re-check the current owner and never release a newer request.
    for (const client of this.clients.keys()) this.pause(client)
    await this.geometry.end(current.view, current.token)
    if (this.maximized !== current) return
    this.maximized = undefined
    this.resume()
    this.status()
  }
  /** The view's channel before this one ends, and what it held passes to this one. */
  private supersede(previous: TerminalChannel, ws: TerminalChannel) {
    if (!this.clients.has(previous)) return
    // The browser gave this channel up while the server still held it open.
    warn('CANVAS_STALL', 'stall', {
      ...previous.names,
      view: logIdentifier(previous.view),
      silent: previous.takenAt ? Date.now() - previous.takenAt : undefined,
    })
    if (this.controller === previous) this.controller = ws
    if (this.downloadController === previous) this.downloadController = ws
    if (this.maximized?.owner === previous && ws.maximized) {
      this.maximized.owner = ws
      this.maximized.handedOver = true
    }
    previous.close('superseded')
  }
  private remember(view: string, record: ViewRecord) {
    this.known.delete(view)
    this.known.set(view, record)
    if (this.known.size <= MAX_KNOWN_VIEWS) return
    for (const [id, old] of this.known)
      if (!this.clients.has(old.channel) && old !== record) {
        this.known.delete(id)
        return
      }
  }
  join(ws: TerminalChannel) {
    if (this.closed || ws.readyState !== 1) return
    const known = this.known.get(ws.view),
      previous = known?.channel
    // An open can be held up on a stuck socket and arrive after the channel that replaced it.
    if (previous && previous.attempt >= ws.attempt) {
      ws.close()
      return
    }
    const record = known ?? { channel: ws }
    record.channel = ws
    this.remember(ws.view, record)
    // Nothing more is taken on the old channel once it is read how far that one got.
    if (previous) {
      ws.taken = Math.max(ws.taken, previous.taken)
      this.supersede(previous, ws)
    }
    clearTimeout(this.idle)
    json(ws, { type: 'resume', taken: previous?.taken ?? null })
    const view: View = {
      record,
      encoder: new GridEncoder(ws.paneBackground),
      shown: false,
      hidden: false,
      focused: false,
      sending: false,
      frameDue: false,
      presentationDue: false,
      readGeneration: 0,
    }
    this.clients.set(ws, view)
    if (!this.controller) this.controller = ws
    json(ws, { type: 'normal-size', ...this.normalSize })
    this.sendMetadata(ws)
    if (this.mouseAreas !== '[]') this.sendMouseAreas(ws)
    for (const state of this.options.states ?? [])
      json(ws, state.message(this.runtimeId, this.windowId))
    this.snapshot(ws)
    this.status()
    json(ws, this.geometry.state(record))
    ws.on('message', (message) => {
      if (this.closed || ws.readyState !== 1 || !this.clients.has(ws)) return
      try {
        this.receive(ws, view, message)
      } catch {
        /* Malformed messages cannot become terminal commands. */
      }
    })
    ws.once('close', () => {
      this.clients.delete(ws)
      if (this.downloadController === ws) this.downloadController = undefined
      if (this.closed) return
      if (this.maximized?.owner === ws) void this.releaseMaximized(ws)
      // A superseded channel's view goes on, with its size.
      else if (record.channel === ws) void this.geometry.end(record)
      if (this.controller === ws) this.controller = this.clients.keys().next().value
      this.status()
      this.closeWhenUnwatched()
    })
  }
  /** A message from a browser on the window. */
  private receive(ws: TerminalChannel, view: View, msg: Record<string, unknown>) {
    switch (msg.type) {
      case 'ping':
        if (typeof msg.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(msg.id))
          json(ws, { type: 'pong', id: msg.id })
        return
      case 'view-visible':
        if (typeof msg.visible === 'boolean') this.viewVisible(ws, view, msg.visible, msg.focused)
        return
      case 'completion-fence':
        if (typeof msg.generation === 'number' && Number.isSafeInteger(msg.generation))
          this.completionFence(ws, view, msg.generation)
        return
      case 'completion-read':
        this.completionRead(ws, view, msg)
        return
      case 'focus':
        if (this.maximized && this.maximized.owner !== ws) return
        this.controller = ws
        this.downloadController = ws
        this.status()
        return
      case 'focus-resize-begin':
        if (typeof msg.token === 'string' && msg.token.length <= 100)
          this.focusResizeBegin(ws, view, msg.token, this.requestedSize(msg))
        return
      case 'focus-resize-update':
        if (this.maximized?.owner === ws && this.maximized.token === msg.token)
          this.geometry.update(view.record, msg.token, this.requestedSize(msg))
        return
      case 'focus-resize-end':
        if (typeof msg.token === 'string') void this.releaseMaximized(ws, msg.token)
        return
      case 'presentation-cancel': {
        if (!Number.isSafeInteger(msg.lease)) return
        const current = this.maximized
        if (current && current.lease === msg.lease)
          void this.releaseMaximized(current.owner, current.token)
        else this.presentation(ws)
        return
      }
      case 'input':
        if (typeof msg.data === 'string' && msg.data.length <= 64 * 1024) this.input(ws, msg.data)
        return
    }
  }
  /** The grid a browser asks for, within what a terminal can be. */
  private requestedSize(msg: Record<string, unknown>): Size {
    return {
      // A wide character needs two columns; one row is valid.
      cols: clamp(msg.cols, 2, 500, this.cols),
      rows: clamp(msg.rows, 1, 200, this.rows),
    }
  }
  private viewVisible(ws: TerminalChannel, view: View, visible: boolean, focused: unknown) {
    // A browser reports focused exactly while this window holds its read focus.
    if (visible && focused === true && !view.focused) {
      view.focused = true
      this.options.onReadFocus?.()
    } else if (!visible || focused === false) view.focused = false
    if (visible === !view.hidden) return
    view.hidden = !visible
    if (visible) this.resume()
    else this.pause(ws)
  }
  /** The browser asks for a completion frame newer than everything it was sent. */
  private completionFence(ws: TerminalChannel, view: View, generation: number) {
    if (generation <= view.readGeneration) return
    view.readGeneration = view.pendingFence = generation
    view.sentFrame = undefined
    void this.proc
      .completionFence()
      .then((frame) => {
        if (!frame || this.closed || !this.clients.has(ws) || view.pendingFence !== generation)
          return
        view.pendingFence = undefined
        this.frame = frame
        if (this.canRender(ws)) {
          view.frameDue = true
          this.pump(ws)
        }
      })
      .catch(() => {})
  }
  /** The browser showed a completion in the focused pane, in the frame it was last sent. */
  private completionRead(ws: TerminalChannel, view: View, msg: Record<string, unknown>) {
    const frame = view.sentFrame
    const pane = frame?.panes.find((pane) => pane.id === msg.paneId && pane.active)
    const completion = { bootId: msg.bootId, sequence: msg.sequence } as CompletionToken
    if (
      !frame ||
      !pane?.completion ||
      msg.generation !== view.readGeneration ||
      view.pendingFence !== undefined ||
      !this.canRender(ws) ||
      pane.id !== this.focusedPaneId ||
      !sameCompletion(pane.completion, completion)
    )
      return
    if (this.proc.acknowledgeCompletion)
      void this.proc.acknowledgeCompletion(pane.id, completion).catch(() => {})
    else this.reads?.acknowledge(this.runtime, frame.id, pane.id, completion)
  }
  private focusResizeBegin(ws: TerminalChannel, view: View, token: string, size: Size) {
    const handed = this.maximized
    if (handed?.handedOver && handed.owner === ws && !handed.releasing) {
      // The lease passed to this channel: the browser names it anew, and nothing else changes.
      handed.handedOver = false
      handed.token = token
      if (view.shown) this.presentation(ws)
    } else this.maximize(ws, token)
    this.geometry.begin(view.record, token, size)
  }
  /**
   * Keys, pastes and pointer input, only from the browser that controls the window. Input leaves
   * the completion frame its reads refer to: a read says the user saw that completion, which input
   * cannot undo, and the completion names itself (boot and turn), which the read must match.
   */
  private input(ws: TerminalChannel, data: string) {
    if (this.locked || this.controller !== ws || (this.maximized && this.maximized.owner !== ws))
      return
    if (this.pasting)
      this.holdInput(
        this.pasting.then(() => {
          if (!this.closed && !this.locked) this.write(data)
        }),
      )
    else this.write(data)
  }
  /** The one way into the window, so that whoever watches what is written sees all of it. */
  private write(data: string) {
    this.proc.write(data)
    this.written.emit(data)
  }
  /** A message for every browser on the window, such as a change of a state it holds. */
  broadcast(message: object) {
    if (this.closed) return
    for (const ws of this.clients.keys()) json(ws, message)
  }
  /** A window state changed: every browser is told, and told again whether it may type. */
  publishState(message: object) {
    this.broadcast(message)
    if (this.locked !== this.lockedSent) this.status()
  }
  /** Keeps the window open with no browser on it until disposed; `closed` hears when it closes. */
  hold(closed: (removed: boolean) => void): Disposable {
    this.holders.add(closed)
    clearTimeout(this.idle)
    return {
      [Symbol.dispose]: () => {
        if (this.holders.delete(closed)) this.closeWhenUnwatched()
      },
    }
  }
  /** A window no browser shows, and nothing holds, closes after a while, unless one comes back. */
  closeWhenUnwatched() {
    if (this.clients.size || this.holders.size || this.closed) return
    clearTimeout(this.idle)
    this.idle = setTimeout(() => void this.close(), IDLE_MS)
    this.idle.unref()
  }
  adoptGeometry(size: Size) {
    if (this.cols === size.cols && this.rows === size.rows) return
    this.proc.resize(size.cols, size.rows)
    this.cols = size.cols
    this.rows = size.rows
    // Browsers wait for the grid of the new size; the old one is never sent again.
    this.grid = undefined
  }
  setNormalSize(size: Size) {
    if (this.closed || (this.normalSize.cols === size.cols && this.normalSize.rows === size.rows))
      return
    this.normalSize = size
    for (const ws of this.clients.keys()) json(ws, { type: 'normal-size', ...size })
    // A shared card/font edit changes the restore size while maximized; it never
    // takes input ownership or replaces an active temporary viewport.
    this.geometry.persistent(size)
  }
  /** A window state leaves people only reading the window. */
  private get locked() {
    return !!this.options.states?.some((state) => state.locksInput?.(this.runtimeId, this.windowId))
  }
  /** Whether browsers were last told the window is locked. */
  private lockedSent = false
  status() {
    const locked = (this.lockedSent = this.locked)
    for (const ws of this.clients.keys())
      json(ws, {
        type: 'status',
        status: 'connected',
        readOnly:
          locked || this.controller !== ws || (!!this.maximized && this.maximized.owner !== ws),
      })
  }
  close(reason?: 'removed'): Promise<void> {
    if (this.closing) return this.closing
    this.closed = true
    for (const waiter of this.outputWaiters) waiter()
    this.owned.dispose()
    const holders = [...this.holders]
    this.holders.clear()
    for (const closed of holders) closed(reason === 'removed')
    this.written[Symbol.dispose]()
    if (reason === 'removed') {
      this.reads?.removeWindow(this.runtime, this.windowId)
      this.options.onRemoved?.()
    }
    clearTimeout(this.idle)
    // A native snapshot confirmed the tab is gone. Notify before asynchronous
    // viewport cleanup so viewers never treat that cleanup as an outage.
    if (reason === 'removed')
      for (const ws of this.clients.keys()) {
        json(ws, { type: 'status', status: 'removed', at: serverTime() })
        ws.close()
      }
    this.closing = (async () => {
      // Restore the viewport before detaching this client.
      await this.geometry.close()
      for (const ws of this.clients.keys()) {
        if (reason !== 'removed') json(ws, { type: 'status', status: 'closed' })
        ws.close()
      }
      this.clients.clear()
      this.maximized = undefined
      try {
        this.proc.kill()
      } catch {}
      await this.options.handle.cleanup().catch(() => {})
      this.options.onClose()
    })()
    return this.closing
  }
}
export class TerminalManager {
  entries = new Map<string, Promise<LiveTerminal>>()
  private readonly live = new Set<LiveTerminal>()
  private stopped = false
  private closingConnections = new Set<string>()
  private closingRuntimes = new Set<string>()
  private readonly intake: NotificationIntake
  /** Connections whose open windows changed what Canvas adds to their listing. */
  readonly listingChanges = new Events<string>()
  private readonly reads?: CompletionReads
  private readonly onWindowRemoved?: (connection: RuntimeConnection, windowId: string) => void
  private readonly normalSize
  private readonly onWindowRead?: (connection: RuntimeConnection, windowId: string) => void

  constructor(
    reads?: CompletionReads,
    onWindowRemoved?: (connection: RuntimeConnection, windowId: string) => void,
    normalSize: (runtimeId: string, windowId: string) => Size = () =>
      normalTerminalGrid(defaultWindowSize, defaultTerminalCell()),
    onWindowRead?: (connection: RuntimeConnection, windowId: string) => void,
  ) {
    this.reads = reads
    this.onWindowRemoved = onWindowRemoved
    this.normalSize = normalSize
    this.onWindowRead = onWindowRead
    this.intake = new NotificationIntake(
      reads,
      (connection) => this.owner(connection),
      (connectionId, runtimeId) =>
        !this.stopped &&
        !this.closingConnections.has(connectionId) &&
        (runtimeId === undefined || !this.closingRuntimes.has(runtimeId)),
    )
  }
  private key(runtimeId: string, windowId: string) {
    return terminalKey(runtimeId, windowId)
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
        result.set(terminal.windowId, terminal.progress)
    return result
  }
  /** An open window's name now; a write's provenance records it. */
  windowName(runtimeId: string, windowId: string): string | undefined {
    for (const terminal of this.live)
      if (!terminal.closed && terminal.runtimeId === runtimeId && terminal.windowId === windowId)
        return terminal.name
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
  refreshNormalSizes() {
    if (this.stopped) return
    for (const terminal of this.live)
      terminal.setNormalSize(this.normalSize(terminal.runtimeId, terminal.windowId))
  }
  async connect(connection: RuntimeConnection, target: TerminalTarget, ws: TerminalChannel) {
    const terminal = await this.open(connection, target)
    terminal.join(ws)
    // A channel that could not join leaves the window as unwatched as before.
    terminal.closeWhenUnwatched()
  }
  /** Each window as it opens, whoever opened it. */
  readonly opened = new Events<LiveTerminal>()
  private readonly states: WindowState[] = []
  /**
   * Window state every viewer holds, such as its capture, recording or takeover. Each is sent to a
   * browser as it joins the window, in the order given here.
   */
  windowState(state: WindowState) {
    this.states.push(state)
  }
  /** Whether a window state leaves people only reading the window. */
  private inputLocked(runtimeId: string, windowId: string) {
    return this.states.some((state) => state.locksInput?.(runtimeId, windowId))
  }
  /**
   * A window's state changed: its normal size, which a state may change (a capture's toolbar),
   * is read again, and every browser on it is told, later ones on joining, with whether they may
   * type when that changed.
   */
  async publish(runtimeId: string, windowId: string, message: object) {
    const terminal = await this.entry(runtimeId, windowId)
    if (!terminal) return
    terminal.setNormalSize(this.normalSize(terminal.runtimeId, windowId))
    terminal.publishState(message)
  }
  /**
   * The window's live terminal, opened with no browser if it was not open. It closes once nothing
   * shows or holds it (LiveTerminal.hold).
   */
  async open(connection: RuntimeConnection, target: TerminalTarget): Promise<LiveTerminal> {
    if (
      this.stopped ||
      this.closingConnections.has(connection.connectionId) ||
      this.closingRuntimes.has(connection.id)
    )
      throw new Error('Terminal service is closing')
    const key = this.key(connection.id, target.windowId)
    if (!this.entries.has(key)) {
      if (this.entries.size >= 100)
        throw new Error('At most 100 active terminal windows are supported')
      const creating = (async () => {
        const handle = await openTerminal(connection, target.spaceId, target.windowId)
        let transport: WindowTransport | undefined
        try {
          const { cols, rows } = this.normalSize(connection.id, target.windowId)
          transport = await handle.connect(cols, rows)
          if (
            this.stopped ||
            this.closingConnections.has(connection.connectionId) ||
            this.closingRuntimes.has(connection.id)
          )
            throw new Error('Terminal service is closing')
          const terminal = new LiveTerminal({
            connection,
            target,
            handle,
            proc: transport,
            size: { cols, rows },
            reads: this.reads,
            onClose: () => {
              this.entries.delete(key)
              this.live.delete(terminal)
              this.intake.observe(terminal.runtime)
              this.listingChanges.emit(connection.connectionId)
            },
            onRemoved: () => this.onWindowRemoved?.(connection, target.windowId),
            states: this.states,
            onReadFocus: () => this.onWindowRead?.(connection, target.windowId),
          })
          this.live.add(terminal)
          this.opened.emit(terminal)
          // A card/font edit may have committed while the native socket opened.
          terminal.setNormalSize(this.normalSize(connection.id, target.windowId))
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
      })()
      this.entries.set(key, creating)
      creating.catch(() => this.entries.delete(key))
    }
    const terminal = await this.entries.get(key)!
    if (
      this.stopped ||
      this.closingConnections.has(connection.connectionId) ||
      this.closingRuntimes.has(connection.id)
    )
      throw new Error('Terminal service is closing')
    if (terminal.closed) throw new Error('Terminal is detaching; reconnect in a moment')
    if (terminal.connectionKey !== connectionKey(connection))
      throw new Error('Terminal connection changed')
    terminal.closeWhenUnwatched()
    return terminal
  }
  /** The window's live terminal, once it has opened; undefined if it is not open or failed. */
  private async entry(runtimeId: string, windowId: string) {
    return this.entries.get(this.key(runtimeId, windowId))?.catch(() => undefined)
  }
  async downloadRecipient(
    runtimeId: string,
    windowId: string,
  ): Promise<{ socket: TerminalChannel; isCurrent(): boolean } | undefined> {
    const terminal = await this.entry(runtimeId, windowId)
    const socket = terminal?.downloadRecipient()
    if (!terminal || !socket) return
    return { socket, isCurrent: () => terminal.downloadRecipient() === socket }
  }
  async paneMap(connection: RuntimeConnection, spaceId: string, windowId: string) {
    return (await this.paneClient(connection, spaceId, windowId)).paneMap()
  }
  private async paneClient(connection: RuntimeConnection, spaceId: string, windowId: string) {
    const terminal = await this.entry(connection.id, windowId)
    if (
      !terminal ||
      terminal.closed ||
      !terminal.clients.size ||
      terminal.spaceId !== spaceId ||
      terminal.connectionKey !== connectionKey(connection)
    )
      throw new Error('Open this window first')
    return terminal.proc
  }
  async paneContext(
    connection: RuntimeConnection,
    spaceId: string,
    windowId: string,
    point: PanePoint,
  ) {
    return (await this.paneClient(connection, spaceId, windowId)).paneContext(point)
  }
  async paneAction(
    connection: RuntimeConnection,
    spaceId: string,
    windowId: string,
    context: PaneContext,
    action: PaneAction,
    authorized: () => boolean,
  ) {
    // A person changes the window's panes only while no session holds it, like its input.
    const allowed = () => authorized() && !this.inputLocked(connection.id, windowId)
    if (!allowed()) throw new Error('takenOver')
    return (await this.paneClient(connection, spaceId, windowId)).paneAction(
      context,
      action,
      allowed,
    )
  }
  async captureFilePaste(runtimeId: string, windowId: string, ws: TerminalChannel) {
    return (await this.entry(runtimeId, windowId))?.captureFilePaste(ws)
  }
  async closeRuntime(runtimeId: string, afterClose?: () => void | Promise<void>) {
    if (this.closingRuntimes.has(runtimeId)) throw new Error('Runtime is already changing')
    this.closingRuntimes.add(runtimeId)
    this.intake.forgetRuntime(runtimeId)
    try {
      await Promise.all(
        [...this.entries.values()].map(async (pending) => {
          const terminal = await pending.catch(() => undefined)
          if (terminal?.runtimeId === runtimeId) await terminal.close()
        }),
      )
      await afterClose?.()
    } finally {
      this.closingRuntimes.delete(runtimeId)
    }
  }
  /** Keep new viewers out until the caller has retired command sockets and committed the connection. */
  async closeConnection(connectionId: string, afterClose?: () => void | Promise<void>) {
    if (this.closingConnections.has(connectionId)) throw new Error('Connection is already changing')
    this.closingConnections.add(connectionId)
    this.intake.forget(connectionId)
    try {
      await Promise.all(
        [...this.entries.values()].map(async (p) => {
          const t = await p.catch(() => undefined)
          if (t?.connectionId === connectionId) await t.close()
        }),
      )
      await afterClose?.()
    } finally {
      this.closingConnections.delete(connectionId)
    }
  }
  async closeAll() {
    this.stopped = true
    this.intake[Symbol.dispose]()
    await Promise.all(
      [...this.entries.values()].map(async (p) => (await p.catch(() => undefined))?.close()),
    )
  }
}
