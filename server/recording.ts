// Recordings of windows: one recorder per window, in one of two modes.
//
// - A normal recording keeps everything from its start until it is stopped, and is saved as an
//   Asset of its window. It stops and saves itself at the global caps (shared/settings.ts) unless a
//   viewer told it to go on, and in any case while the disk can still hold its save.
// - A dashcam keeps only the latest stretch, by the global dashcam caps. A viewer may save a copy
//   of it, turn it into a normal recording whose head it becomes, or stop it. It stays on across
//   restarts of the server.
//
// The seam is the window's live terminal (terminals.ts): the recorder takes the grid Canvas
// composed for it, as every browser does, and everything written into the window. A recorded
// window is held open with no browser on it, which until 0.7.0 no window was; if it closes for
// any reason but its removal, the recorder pauses and opens it again. Its clock stops meanwhile,
// so neither a lost connection nor a restart leaves a gap in what it recorded.
//
// What is recorded goes to disk as it is recorded: segments of about ten seconds each, which each
// start with a full frame, so a dashcam can drop its oldest and a recording that was cut short
// by a crash is saved when the server next starts. The browsers on a window hold its state, as
// they hold its capture: sent to each as it joins, and to all of them when it changes.
import { randomUUID } from 'node:crypto'
import {
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  statfs,
  writeFile,
  type FileHandle,
} from 'node:fs/promises'
import { join } from 'node:path'
import type { FrameData } from './herdr/wire.ts'
import type { AssetStore } from './assets.ts'
import { assetPath } from './asset-records.ts'
import { listResources, type RuntimeResource } from './runtimes.ts'
import type { RuntimeConnection, Store } from './state.ts'
import type { LiveTerminal, TerminalManager, TerminalTarget } from './terminals.ts'
import type { WindowMetadata } from '../shared/window-metadata.ts'
import type {
  RecordingDescriptor,
  RecordingMode,
  RecordingState,
  RecordingStop,
} from '../shared/recording.ts'
import { assetNameValue } from '../shared/assets.ts'
import { cssColour, terminalTheme } from '../shared/terminal-theme.ts'
import { logType, logWindow } from '../shared/log-line.ts'
import { warn } from './log.ts'
import {
  CastClock,
  capState,
  castHeader,
  castLine,
  frameOutput,
  readInterval,
  ringTrim,
  withInterval,
  type CastCode,
} from './recording-cast.ts'

/** How long a segment runs before the next one starts with a full frame. */
const SEGMENT_MS = 10_000
/** The most frames a second a recording keeps: smooth to watch, without a frame per redraw. */
const FRAME_MS = 1000 / 30
/** How often a recording writes what it holds and looks at its caps. */
const TICK_MS = 1000
/** How often its viewers are told its elapsed time and size, for a stop dialog to show them. */
const PUBLISH_MS = 1000
/** Free space a save leaves for everything else: a recording stops while it can still be saved. */
const DISK_RESERVE = 256 * 1024 * 1024
/** How long a recorder waits to open its window again, doubling up to the last. */
const REOPEN_MS = [2_000, 4_000, 8_000, 15_000, 30_000, 60_000]

const refusals = {
  'recording-active': 'This window is already being recorded',
  'recording-disk-full': 'Not enough disk space to record',
  'recording-unavailable': 'This window cannot be recorded now',
} as const
/** A recording refused, by a code each browser says in its own language. */
export class RecordingError extends Error {
  readonly reason

  constructor(reason: keyof typeof refusals) {
    super(refusals[reason])
    this.reason = reason
  }
}

/** What a recording keeps of itself on disk, beside its segments. */
interface Meta {
  mode: RecordingMode
  input: boolean
  connectionId: string
  runtimeId: string
  spaceId: string
  windowId: string
  /** The connection's and window's names when last seen, for a save after either is gone. */
  connection: string
  window: string
  startedAt: number
  unlimited?: boolean
}

/** A segment's first line: the terminal it starts at, and when. */
interface SegmentHead {
  cols: number
  rows: number
  /** Wall-clock milliseconds, for the recording's timestamp. */
  startedAt: number
  /** Recording time in milliseconds when it began. */
  at: number
  /** Recording time of the event before its first: its intervals count from there. */
  from: number
}
interface Segment extends SegmentHead {
  index: number
  /** Bytes of its events, not counting its first line. */
  bytes: number
}

const segmentName = (index: number) => `${String(index).padStart(8, '0')}.seg`
const windowKey = (runtimeId: string, windowId: string) => `${runtimeId}/${windowId}`

/** What a terminal needs of Canvas's terminals: to open a window, and to tell its viewers. */
export type RecordingTerminals = Pick<
  TerminalManager,
  'open' | 'opened' | 'windowState' | 'publish' | 'announce'
>

/** One window's recording: what it writes, and to which segment. */
class Recorder {
  readonly segments: Segment[] = []
  terminal?: LiveTerminal
  /** Subscriptions to the terminal, and its hold. */
  private attached?: DisposableStack
  private file?: FileHandle
  private pending = ''
  private writes: Promise<void> = Promise.resolve()
  failed = false
  private readonly clock: CastClock
  /** Recording time before the current attachment, and when that began. */
  private base: number
  private since?: number
  /** The screen as the recording last showed it, and the newest one not yet written. */
  private scene?: FrameData
  private latest?: FrameData
  private size: { cols: number; rows: number }
  private frameTimer?: ReturnType<typeof setTimeout>
  private lastFrame = -Infinity
  /** What each agent was last doing, for markers when it changes. */
  private statuses?: Map<string, string>
  nearCap = false
  /** Recording time its viewers were last told its size at, so they hear of it every second. */
  publishedAt = 0
  timer?: ReturnType<typeof setInterval>
  reopening?: { timer: ReturnType<typeof setTimeout>; attempt: number }

  readonly directory
  readonly meta

  constructor(
    directory: string,
    meta: Meta,
    size: { cols: number; rows: number },
    /** The recording time of its last event, when it continues one already on disk. */
    at = 0,
  ) {
    this.directory = directory
    this.meta = meta
    this.size = size
    this.base = at
    this.clock = new CastClock(at)
  }

  get target(): TerminalTarget {
    return {
      runtimeId: this.meta.runtimeId,
      spaceId: this.meta.spaceId,
      windowId: this.meta.windowId,
    }
  }
  get key() {
    return windowKey(this.meta.runtimeId, this.meta.windowId)
  }
  /** Recording time: it stops while the window is away. */
  now() {
    return this.base + (this.since === undefined ? 0 : performance.now() - this.since)
  }
  get bytes() {
    return this.segments.reduce((total, segment) => total + segment.bytes, 0)
  }
  /** Recording time from the first segment it keeps. */
  get duration() {
    return this.now() - (this.segments[0]?.at ?? 0)
  }
  descriptor(): RecordingDescriptor {
    return {
      mode: this.meta.mode,
      startedAt: this.segments[0]?.startedAt ?? this.meta.startedAt,
      input: this.meta.input,
      bytes: this.bytes,
      ms: Math.round(this.duration),
      ...(this.nearCap ? { nearCap: true } : {}),
      ...(this.meta.unlimited ? { unlimited: true } : {}),
    }
  }

  attach(terminal: LiveTerminal, attached: DisposableStack) {
    this.terminal = terminal
    this.attached = attached
    this.since = performance.now()
    this.statuses = undefined
  }
  /** The window is away: nothing more arrives, and recording time stops until it is back. */
  detach() {
    this.attached?.dispose()
    this.attached = undefined
    this.terminal = undefined
    // The last screen it was shown is recorded now rather than lost with the frame's timer.
    clearTimeout(this.frameTimer)
    this.frame()
    if (this.since !== undefined) this.base += performance.now() - this.since
    this.since = undefined
  }

  private event(code: CastCode, data: string) {
    if (this.failed) return
    const line = castLine(this.clock.interval(this.now()), code, data)
    this.pending += line
    this.segments.at(-1)!.bytes += Buffer.byteLength(line)
  }

  /** A grid the window showed; frames are written at most so often, the newest of them. */
  screen(grid: FrameData) {
    this.latest = grid
    if (this.frameTimer) return
    const wait = Math.max(0, FRAME_MS - (performance.now() - this.lastFrame))
    this.frameTimer = setTimeout(() => this.frame(), wait)
  }
  private frame() {
    this.frameTimer = undefined
    const grid = this.latest
    this.latest = undefined
    if (!grid) return
    this.lastFrame = performance.now()
    if (grid.width !== this.size.cols || grid.height !== this.size.rows) {
      this.size = { cols: grid.width, rows: grid.height }
      this.event('r', `${grid.width}x${grid.height}`)
      this.scene = undefined
    }
    const output = frameOutput(grid, this.scene)
    this.scene = grid
    if (output) this.event('o', output)
  }
  /** What was written into the window, kept only when the recording keeps input. */
  input(data: string) {
    if (this.meta.input && data) this.event('i', data)
  }
  marker(label: string) {
    this.event('m', label)
  }
  /** A marker for each agent whose state changed; the first metadata only sets where they stand. */
  metadata(metadata: WindowMetadata) {
    if (metadata.name !== this.meta.window) {
      this.meta.window = metadata.name
      void this.persist()
    }
    const next = new Map(
      metadata.panes
        .filter((pane) => pane.status !== 'unknown')
        .map((pane) => [pane.id, `${pane.agent || pane.name}: ${pane.status}`]),
    )
    if (this.statuses)
      for (const [pane, label] of next) if (this.statuses.get(pane) !== label) this.marker(label)
    this.statuses = next
  }
  exit() {
    this.event('x', '0')
  }

  /** Makes its directory, records what it is, and starts its first segment, in that order. */
  begin() {
    this.writes = this.writes
      .then(async () => void (await mkdir(this.directory, { mode: 0o700 })))
      .catch((error) => this.fail(error))
    void this.persist()
    return this.rotate()
  }
  /**
   * Starts the next segment, from a full frame of what it shows. What came before goes to the
   * segment before; the writes stay in order, so nothing is recorded in between or lost.
   */
  rotate() {
    const text = this.pending
    this.pending = ''
    const index = (this.segments.at(-1)?.index ?? -1) + 1
    const head: SegmentHead = {
      cols: this.scene?.width ?? this.size.cols,
      rows: this.scene?.height ?? this.size.rows,
      startedAt: Date.now(),
      at: this.now(),
      from: this.clock.written,
    }
    this.segments.push({ ...head, index, bytes: 0 })
    this.writes = this.writes
      .then(async () => {
        // The file before is the one the writes before this opened, whenever this one began.
        if (text) await this.file?.write(text)
        await this.file?.close()
        this.file = undefined
        this.file = await open(join(this.directory, segmentName(index)), 'ax', 0o600)
        await this.file.write(JSON.stringify(head) + '\n')
      })
      .catch((error) => this.fail(error))
    if (this.scene) {
      this.size = { cols: this.scene.width, rows: this.scene.height }
      this.event('o', frameOutput(this.scene))
    }
    return this.writes
  }
  /** Writes what is pending, in order with what was written before it. */
  flush() {
    const text = this.pending
    this.pending = ''
    if (text)
      this.writes = this.writes
        .then(async () => void (await this.file?.write(text)))
        .catch((error) => this.fail(error))
    return this.writes
  }
  /** A write that failed ends the recording: what is on disk is all it will have. */
  private fail(error: unknown) {
    if (this.failed) return
    this.failed = true
    warn('CANVAS_RECORDING', 'recording', {
      w: logWindow({ runtimeId: this.meta.runtimeId, windowId: this.meta.windowId }),
      state: 'failed',
      code: error instanceof Error && 'code' in error ? logType(error.code) : undefined,
    })
  }
  /** Removes the oldest segments a dashcam no longer keeps. */
  async trim(keep: { seconds: number; bytes: number }) {
    const drop = ringTrim(this.segments, this.now(), keep)
    for (const segment of this.segments.splice(0, drop))
      await rm(join(this.directory, segmentName(segment.index)), { force: true })
  }
  /** Keeps what it is on disk, in order with its writes. */
  persist() {
    const meta = JSON.stringify(this.meta)
    return (this.writes = this.writes
      .then(() => writeFile(join(this.directory, 'recording.json'), meta, { mode: 0o600 }))
      .catch((error) => this.fail(error)))
  }
  /** Stops writing; what is on disk stays. */
  async close() {
    clearInterval(this.timer)
    clearTimeout(this.reopening?.timer)
    this.reopening = undefined
    this.detach()
    await this.flush()
    await (this.writes = this.writes
      .then(async () => {
        await this.file?.close()
        this.file = undefined
      })
      .catch(() => {}))
  }
}

/**
 * Every recording, its files and its Assets. Recordings start and stop at the request of a browser
 * (routes/recording.ts); anything else that wants a moment marked in one calls `mark`.
 */
export class RecordingService {
  private readonly recorders = new Map<string, Recorder>()
  /** Saves under way, which the server waits for before it stops. */
  private readonly saving = new Set<Promise<unknown>>()
  private stopping = false
  private readonly options

  constructor(options: {
    store: Store
    assets: AssetStore
    terminals: RecordingTerminals
    /** Where recordings are written as they are made, beside the rest of Canvas's data. */
    directory: string
    /** Bytes free on the disk that holds `directory`. */
    freeSpace?(directory: string): Promise<number>
    resources?(connection: RuntimeConnection): Promise<RuntimeResource>
    segmentMs?: number
    tickMs?: number
    reopenMs?: readonly number[]
  }) {
    this.options = options
    options.terminals.windowState({
      message: (runtimeId, windowId) => this.state(runtimeId, windowId),
    })
    // A window opened by a browser while its recorder waited for it is taken up at once.
    options.terminals.opened.subscribe((terminal) => {
      const recorder = this.recorders.get(windowKey(terminal.runtimeId, terminal.windowId))
      if (recorder) this.attach(recorder, terminal)
    })
  }

  private state(runtimeId: string, windowId: string): RecordingState {
    return {
      type: 'recording',
      recording: this.recorders.get(windowKey(runtimeId, windowId))?.descriptor() ?? null,
    }
  }
  private publish(runtimeId: string, windowId: string) {
    void this.options.terminals.publish(runtimeId, windowId, this.state(runtimeId, windowId))
  }
  /** The window's recording, as its viewers see it. */
  current(runtimeId: string, windowId: string): RecordingDescriptor | null {
    return this.state(runtimeId, windowId).recording
  }
  /** A moment worth finding again in the window's recording, if it has one: a takeover, say. */
  mark(runtimeId: string, windowId: string, label: string) {
    this.recorders.get(windowKey(runtimeId, windowId))?.marker(label)
  }

  private async free() {
    return this.options.freeSpace
      ? this.options.freeSpace(this.options.directory)
      : await statfs(this.options.directory).then((disk) => disk.bavail * disk.bsize)
  }

  async start(
    connection: RuntimeConnection,
    target: TerminalTarget,
    mode: RecordingMode,
    input: boolean,
  ) {
    const key = windowKey(target.runtimeId, target.windowId)
    if (this.stopping) throw new RecordingError('recording-unavailable')
    if (this.recorders.has(key)) throw new RecordingError('recording-active')
    await mkdir(this.options.directory, { recursive: true, mode: 0o700 })
    if ((await this.free()) < DISK_RESERVE) throw new RecordingError('recording-disk-full')
    const terminal = await this.options.terminals.open(connection, target)
    // From here on nothing waits until the recorder is the window's, so two starts make one.
    if (this.stopping) throw new RecordingError('recording-unavailable')
    if (this.recorders.has(key)) throw new RecordingError('recording-active')
    const recorder = new Recorder(
      join(this.options.directory, randomUUID()),
      {
        mode,
        input,
        connectionId: connection.connectionId,
        runtimeId: target.runtimeId,
        spaceId: target.spaceId,
        windowId: target.windowId,
        connection: connection.connectionName,
        window: terminal.name ?? target.windowId,
        startedAt: Date.now(),
      },
      { cols: terminal.cols, rows: terminal.rows },
    )
    this.recorders.set(key, recorder)
    const begun = recorder.begin()
    this.run(recorder)
    this.attach(recorder, terminal)
    this.publish(target.runtimeId, target.windowId)
    await begun
    // A recording that cannot write is refused at once, not stopped by its first tick.
    if (recorder.failed && this.recorders.get(key) === recorder) {
      this.recorders.delete(key)
      await recorder.close()
      await rm(recorder.directory, { recursive: true, force: true })
      this.publish(target.runtimeId, target.windowId)
      throw new RecordingError('recording-unavailable')
    }
  }
  /** Runs a save the server waits for if it stops meanwhile. */
  private track<T>(save: Promise<T>): Promise<T> {
    this.saving.add(save)
    void save.finally(() => this.saving.delete(save)).catch(() => {})
    return save
  }

  /**
   * Stops a recording: saved as an Asset of its window, or discarded if asked. One that recorded
   * nothing at all is discarded either way.
   */
  stop(runtimeId: string, windowId: string, save = true): Promise<RecordingStop> {
    const recorder = this.recorders.get(windowKey(runtimeId, windowId))
    if (!recorder) return Promise.resolve({ ok: false, reason: 'refused' })
    this.recorders.delete(recorder.key)
    return this.track(
      (async (): Promise<RecordingStop> => {
        await recorder.close()
        this.publish(runtimeId, windowId)
        const asset = save ? await this.save(recorder) : undefined
        await rm(recorder.directory, { recursive: true, force: true })
        return asset ? { ok: true, asset } : { ok: true, discarded: true }
      })(),
    )
  }
  /** A dashcam's latest stretch, saved as an Asset while it goes on. */
  async clip(runtimeId: string, windowId: string): Promise<RecordingStop> {
    const recorder = this.recorders.get(windowKey(runtimeId, windowId))
    if (recorder?.meta.mode !== 'dashcam') return { ok: false, reason: 'refused' }
    await recorder.flush()
    const asset = await this.track(this.save(recorder))
    return asset ? { ok: true, asset } : { ok: false, reason: 'refused' }
  }
  /** A dashcam goes on as a normal recording, its latest stretch the recording's beginning. */
  async convert(runtimeId: string, windowId: string) {
    const recorder = this.recorders.get(windowKey(runtimeId, windowId))
    if (recorder?.meta.mode !== 'dashcam') return false
    recorder.meta.mode = 'normal'
    await recorder.persist()
    this.publish(runtimeId, windowId)
    return true
  }
  /** A normal recording near its cap goes on past it; only a full disk stops it now. */
  async unlimited(runtimeId: string, windowId: string) {
    const recorder = this.recorders.get(windowKey(runtimeId, windowId))
    if (recorder?.meta.mode !== 'normal') return false
    recorder.meta.unlimited = true
    recorder.nearCap = false
    await recorder.persist()
    this.publish(runtimeId, windowId)
    return true
  }

  private attach(recorder: Recorder, terminal: LiveTerminal) {
    // A recorder stopped while its window opened again does not take the window up.
    if (
      recorder.terminal === terminal ||
      terminal.closed ||
      this.stopping ||
      this.recorders.get(recorder.key) !== recorder
    )
      return
    recorder.detach()
    clearTimeout(recorder.reopening?.timer)
    recorder.reopening = undefined
    const attached = new DisposableStack()
    attached.use(terminal.hold((removed) => this.away(recorder, terminal, removed)))
    attached.use(terminal.proc.screen.subscribe(({ grid }) => recorder.screen(grid)))
    attached.use(terminal.proc.metadata.subscribe((metadata) => recorder.metadata(metadata)))
    attached.use(terminal.written.subscribe((data) => recorder.input(data)))
    recorder.attach(terminal, attached)
  }
  /** The window closed: removed, its recording ends; otherwise it is opened again. */
  private away(recorder: Recorder, terminal: LiveTerminal, removed: boolean) {
    if (recorder.terminal !== terminal) return
    recorder.detach()
    if (this.stopping || this.recorders.get(recorder.key) !== recorder) return
    if (removed) void this.end(recorder, true)
    else this.reopen(recorder)
  }
  private reopen(recorder: Recorder) {
    const attempt = recorder.reopening ? recorder.reopening.attempt + 1 : 0
    const delays = this.options.reopenMs ?? REOPEN_MS
    const timer = setTimeout(
      () => void this.tryOpen(recorder),
      delays[Math.min(attempt, delays.length - 1)],
    )
    timer.unref()
    recorder.reopening = { timer, attempt }
  }
  private async tryOpen(recorder: Recorder) {
    if (this.stopping || this.recorders.get(recorder.key) !== recorder || recorder.terminal) return
    const resolved = this.options.store.resolveRuntime(recorder.meta.runtimeId)
    if (!resolved) return void (await this.end(recorder, true))
    const connection = resolved.runtime
    this.named(recorder, resolved.connection.name)
    try {
      this.attach(recorder, await this.options.terminals.open(connection, recorder.target))
    } catch {
      // A window its connection lists no longer is gone for good; anything else may come back.
      const listing = await (this.options.resources ?? listResources)(resolved.runtime).catch(
        () => undefined,
      )
      const gone =
        listing?.status === 'online' &&
        !listing.spaces.some((space) =>
          space.windows.some((window) => window.id === recorder.meta.windowId),
        )
      if (gone) await this.end(recorder, true)
      else if (this.recorders.get(recorder.key) === recorder && !recorder.terminal)
        this.reopen(recorder)
    }
  }

  /** A recording that fails with no one asking says so, once, to every browser. */
  private fail(recorder: Recorder) {
    const runtime = this.options.store.resolveRuntime(recorder.meta.runtimeId)
    this.options.terminals.announce({
      kind: 'failure',
      connectionId: runtime?.connection.id ?? '',
      runtimeId: recorder.meta.runtimeId,
      windowId: recorder.meta.windowId,
      failure: 'recording',
    })
    return this.end(recorder, false)
  }

  /** The connection's name as last seen, kept for a save after it is gone. */
  private named(recorder: Recorder, connection: string) {
    if (recorder.meta.connection === connection) return
    recorder.meta.connection = connection
    void recorder.persist()
  }

  /**
   * A recording that ends without being asked: a normal one is saved, a dashcam is dropped with
   * its window, as there is nothing left to save it from.
   */
  private end(recorder: Recorder, removed: boolean) {
    if (this.recorders.get(recorder.key) !== recorder) return Promise.resolve()
    this.recorders.delete(recorder.key)
    if (removed && recorder.meta.mode === 'normal') recorder.exit()
    return this.track(
      (async () => {
        await recorder.close()
        this.publish(recorder.meta.runtimeId, recorder.meta.windowId)
        if (recorder.meta.mode === 'normal') await this.save(recorder)
        await rm(recorder.directory, { recursive: true, force: true })
      })().catch(() =>
        // A save that failed leaves the recording on disk: the next start saves it.
        warn('CANVAS_RECORDING', 'recording', {
          w: logWindow({ runtimeId: recorder.meta.runtimeId, windowId: recorder.meta.windowId }),
          state: 'failed',
        }),
      ),
    )
  }

  /** Writes, rotates, trims and checks each recording on one tick. */
  private run(recorder: Recorder) {
    const segmentMs = this.options.segmentMs ?? SEGMENT_MS
    let busy = false
    recorder.timer = setInterval(() => {
      if (busy) return
      busy = true
      void this.tick(recorder, segmentMs)
        .catch(() => {})
        .finally(() => (busy = false))
    }, this.options.tickMs ?? TICK_MS)
    recorder.timer.unref()
  }
  private async tick(recorder: Recorder, segmentMs: number) {
    if (this.recorders.get(recorder.key) !== recorder) return
    if (recorder.failed) return void (await this.fail(recorder))
    const settings = this.options.store.settings().recording
    const now = recorder.now()
    const rotating = now - recorder.segments.at(-1)!.at >= segmentMs
    await (rotating ? recorder.rotate() : recorder.flush())
    if (rotating && recorder.meta.mode === 'dashcam')
      await recorder.trim({ seconds: settings.dashcamSeconds, bytes: settings.dashcamBytes })
    let changed = false
    if (recorder.meta.mode === 'normal') {
      // A save copies the recording once more, so it stops while the disk still holds that copy.
      if (rotating && (await this.free()) < recorder.bytes + DISK_RESERVE)
        return void (await this.fail(recorder))
      const state = capState(
        { ms: recorder.duration, bytes: recorder.bytes },
        settings,
        !!recorder.meta.unlimited,
      )
      if (state === 'reached') return void (await this.end(recorder, false))
      changed = (state === 'near') !== recorder.nearCap
      recorder.nearCap = state === 'near'
    }
    // Viewers are told its elapsed time and size at most once a second, so a stop dialog shows
    // both as they are, and at once as a segment begins or the cap comes near.
    if (rotating || changed || now - recorder.publishedAt >= PUBLISH_MS) {
      recorder.publishedAt = now
      this.publish(recorder.meta.runtimeId, recorder.meta.windowId)
    }
  }

  /**
   * Saves the segments as one `.cast` Asset of the window, streamed into storage so a long
   * recording is never held in memory. A recording with no event at all is not saved.
   */
  private async save(
    recorder: Recorder,
  ): Promise<{ id: string; name: string; hash: string } | undefined> {
    const { meta } = recorder
    const segments = [...recorder.segments]
    const blob = await this.options.assets.beginBlob()
    // The header gives the terminal the first event finds.
    const header = (at: { cols: number; rows: number; startedAt: number }) =>
      blob.write(
        Buffer.from(
          castHeader({
            cols: at.cols,
            rows: at.rows,
            timestamp: Math.floor(at.startedAt / 1000),
            title: meta.window,
            theme: {
              fg: cssColour(terminalTheme.foreground),
              bg: cssColour(terminalTheme.background),
              palette: terminalTheme.ansi.map(cssColour).join(':'),
            },
          }),
        ),
      )
    let started = false
    try {
      for (const segment of segments) {
        // A dashcam may drop its oldest segment while a copy of it is being saved.
        const text = await readFile(
          join(recorder.directory, segmentName(segment.index)),
          'utf8',
        ).catch(() => '')
        const lines = text.split('\n')
        // The first line is the segment's own; a last one without its newline was cut short.
        lines.pop()
        const events = lines.slice(1)
        if (!events.length) continue
        if (!started) {
          await header(segment)
          // The first event starts the recording, whatever came before it.
          events[0] = withInterval(events[0]!, 0)
          started = true
        }
        await blob.write(Buffer.from(events.join('\n') + '\n'))
      }
      if (!started) return void (await blob.abort())
      await blob.finish()
    } catch (error) {
      await blob.abort()
      throw error
    }
    const name = recordingName(meta.window, segments[0]?.startedAt ?? meta.startedAt)
    const asset = await blob.commit((hash) =>
      this.options.store.assets.create({
        // The window it recorded and when it began, which is what tells one recording from another.
        name: assetNameValue(name.replace(/\.cast$/u, '')) ?? 'Recording',
        provenance: {
          kind: 'recording',
          connection: meta.connection,
          window: meta.window,
        },
        association: {
          runtimeId: meta.runtimeId,
          windowId: meta.windowId,
        },
        pushedBy:
          meta.connectionId ?? this.options.store.resolveRuntime(meta.runtimeId)?.connection.id,
        files: [{ path: name, hash }],
      }),
    )
    return { id: asset.id, name, hash: asset.files[0]!.current.hash }
  }

  /**
   * Takes up what the last run left: a normal recording it could not save is saved now, and every
   * dashcam goes on, from where it was, once its window is open again. It never fails: what it
   * cannot take up stays on disk for the next start.
   */
  async resume() {
    const entries = await mkdir(this.options.directory, { recursive: true, mode: 0o700 })
      .then(() => readdir(this.options.directory, { withFileTypes: true }))
      .catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const directory = join(this.options.directory, entry.name)
      // A recording that never wrote what it is cannot be saved or resumed; nothing else is here.
      const meta = await readFile(join(directory, 'recording.json'), 'utf8')
        .then((text) => JSON.parse(text) as Meta)
        .catch(() => undefined)
      if (!meta) {
        await rm(directory, { recursive: true, force: true }).catch(() => {})
        continue
      }
      try {
        const segments = await readSegments(directory)
        const last = segments.at(-1)
        const recorder = new Recorder(
          directory,
          meta,
          { cols: last?.cols ?? 80, rows: last?.rows ?? 24 },
          last ? last.from + (await recordedIn(directory, last)) : 0,
        )
        recorder.segments.push(...segments)
        const key = recorder.key
        if (meta.mode === 'normal' || this.recorders.has(key)) {
          await this.save(recorder)
          await rm(directory, { recursive: true, force: true })
          continue
        }
        if (!this.options.store.resolveRuntime(meta.runtimeId)) {
          await rm(directory, { recursive: true, force: true })
          continue
        }
        this.recorders.set(key, recorder)
        void recorder.rotate()
        this.run(recorder)
        void this.tryOpen(recorder)
      } catch {
        // It stays on disk for the next start to try again.
        warn('CANVAS_RECORDING', 'recording', {
          w: logWindow({ runtimeId: meta.runtimeId, windowId: meta.windowId }),
          state: 'failed',
        })
      }
    }
  }

  /**
   * Before the server stops: a normal recording is saved, a dashcam kept for the next run, and
   * every save under way finishes.
   */
  async close() {
    this.stopping = true
    const recorders = [...this.recorders.values()]
    this.recorders.clear()
    for (const recorder of recorders) {
      await recorder.close()
      if (recorder.meta.mode === 'normal')
        await this.save(recorder)
          .then(() => rm(recorder.directory, { recursive: true, force: true }))
          .catch(() => {})
    }
    await Promise.allSettled(this.saving)
  }
}

/** The segments on disk, oldest first, each with its first line read. */
async function readSegments(directory: string): Promise<Segment[]> {
  const segments: Segment[] = []
  for (const name of (await readdir(directory))
    .filter((name) => /^\d{8}\.seg$/u.test(name))
    .sort()) {
    const text = await readFile(join(directory, name), 'utf8')
    const end = text.indexOf('\n')
    if (end < 0) continue
    const head = JSON.parse(text.slice(0, end)) as SegmentHead
    segments.push({
      ...head,
      index: Number(name.slice(0, 8)),
      bytes: Buffer.byteLength(text) - end - 1,
    })
  }
  return segments
}
/** The recording time a segment covers, from its events' intervals. */
async function recordedIn(directory: string, segment: Segment): Promise<number> {
  const lines = (await readFile(join(directory, segmentName(segment.index)), 'utf8')).split('\n')
  lines.pop()
  return lines
    .slice(1)
    .reduce((total, line) => total + Math.round((readInterval(line)?.interval ?? 0) * 1000), 0)
}

/** `<window name> <local time>.cast`, a name every system can keep. */
export function recordingName(window: string, at: number): string {
  const stamp = Temporal.Instant.fromEpochMilliseconds(at)
    .toZonedDateTimeISO(Temporal.Now.timeZoneId())
    .toPlainDateTime()
    .toString({ smallestUnit: 'second' })
    .replace('T', ' ')
    .replaceAll(':', '.')
  const characters = [
    ...window
      .replace(/[\\/:*?"<>|\x00-\x1f\x7f]/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim(),
  ]
  // Whole characters come off the end until the name fits a file name with its time.
  while (Buffer.byteLength(characters.join('')) > 200) characters.pop()
  const base = characters.join('')
  return assetPath(`${base || 'Recording'} ${stamp}.cast`)
}
