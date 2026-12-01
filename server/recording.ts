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
import { listResources, type SourceResource } from './runtimes.ts'
import type { Source, Store } from './state.ts'
import type { LiveTerminal, TerminalManager, TerminalTarget } from './terminals.ts'
import type { WindowMetadata } from '../shared/window-metadata.ts'
import type {
  RecordingDescriptor,
  RecordingMode,
  RecordingState,
  RecordingStop,
} from '../shared/recording.ts'
import { cssColour, terminalTheme } from '../shared/terminal-theme.ts'
import { logType, logWindow } from '../shared/log-line.ts'
import { warn } from './log.ts'
import {
  CastClock,
  InputText,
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
/** Free space a save leaves for everything else: a recording stops while it can still be saved. */
const DISK_RESERVE = 256 * 1024 * 1024
/** How long a recorder waits to open its window again, doubling up to the last. */
const REOPEN_MS = [2_000, 4_000, 8_000, 15_000, 30_000, 60_000]

export class RecordingError extends Error {
  constructor(readonly reason: 'recording-active' | 'recording-disk-full') {
    super(
      reason === 'recording-active'
        ? 'This window is already being recorded'
        : 'Not enough disk space to record',
    )
  }
}

/** What a recording keeps of itself on disk, beside its segments. */
interface Meta {
  mode: RecordingMode
  input: boolean
  sourceId: string
  spaceId: string
  windowId: string
  /** The window's name when last seen, for a save after it is gone. */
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
const windowKey = (sourceId: string, windowId: string) => `${sourceId}/${windowId}`

/** What a terminal needs of Canvas's terminals: to open a window, and to tell its viewers. */
export type RecordingTerminals = Pick<
  TerminalManager,
  'open' | 'opened' | 'windowState' | 'publish'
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
  private readonly typed = new InputText()
  /** What each agent was last doing, for markers when it changes. */
  private statuses?: Map<string, string>
  nearCap = false
  timer?: ReturnType<typeof setInterval>
  reopening?: { timer: ReturnType<typeof setTimeout>; attempt: number }

  constructor(
    readonly directory: string,
    readonly meta: Meta,
    size: { cols: number; rows: number },
    /** The recording time of its last event, when it continues one already on disk. */
    at = 0,
  ) {
    this.size = size
    this.base = at
    this.clock = new CastClock(at)
  }

  get target(): TerminalTarget {
    return {
      sourceId: this.meta.sourceId,
      spaceId: this.meta.spaceId,
      windowId: this.meta.windowId,
    }
  }
  get key() {
    return windowKey(this.meta.sourceId, this.meta.windowId)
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
    if (this.meta.input) {
      const text = this.typed.read(data)
      if (text) this.event('i', text)
    }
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
      w: logWindow(this.meta),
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
  private stopping = false
  constructor(
    private readonly options: {
      store: Store
      assets: AssetStore
      terminals: RecordingTerminals
      /** Where recordings are written as they are made, beside the rest of Canvas's data. */
      directory: string
      /** Bytes free on the disk that holds `directory`. */
      freeSpace?(directory: string): Promise<number>
      resources?(source: Source): Promise<SourceResource>
      segmentMs?: number
      tickMs?: number
    },
  ) {
    options.terminals.windowState((sourceId, windowId) => this.state(sourceId, windowId))
    // A window opened by a browser while its recorder waited for it is taken up at once.
    options.terminals.opened.subscribe((terminal) => {
      const recorder = this.recorders.get(windowKey(terminal.sourceId, terminal.windowId))
      if (recorder) this.attach(recorder, terminal)
    })
  }

  private state(sourceId: string, windowId: string): RecordingState {
    return {
      type: 'recording',
      recording: this.recorders.get(windowKey(sourceId, windowId))?.descriptor() ?? null,
    }
  }
  private publish(sourceId: string, windowId: string) {
    void this.options.terminals.publish(sourceId, windowId, this.state(sourceId, windowId))
  }
  /** The window's recording, as its viewers see it. */
  current(sourceId: string, windowId: string): RecordingDescriptor | null {
    return this.state(sourceId, windowId).recording
  }
  /** A moment worth finding again in the window's recording, if it has one: a takeover, say. */
  mark(sourceId: string, windowId: string, label: string) {
    this.recorders.get(windowKey(sourceId, windowId))?.marker(label)
  }

  private async free() {
    return this.options.freeSpace
      ? this.options.freeSpace(this.options.directory)
      : await statfs(this.options.directory).then((disk) => disk.bavail * disk.bsize)
  }

  async start(source: Source, target: TerminalTarget, mode: RecordingMode, input: boolean) {
    const key = windowKey(source.id, target.windowId)
    if (this.stopping) throw new Error('Canvas is stopping')
    if (this.recorders.has(key)) throw new RecordingError('recording-active')
    await mkdir(this.options.directory, { recursive: true, mode: 0o700 })
    if ((await this.free()) < DISK_RESERVE) throw new RecordingError('recording-disk-full')
    const terminal = await this.options.terminals.open(source, target)
    // From here on nothing waits until the recorder is the window's, so two starts make one.
    if (this.recorders.has(key) || this.stopping) throw new RecordingError('recording-active')
    const recorder = new Recorder(
      join(this.options.directory, randomUUID()),
      {
        mode,
        input,
        sourceId: source.id,
        spaceId: target.spaceId,
        windowId: target.windowId,
        window: terminal.name ?? target.windowId,
        startedAt: Date.now(),
      },
      { cols: terminal.cols, rows: terminal.rows },
    )
    this.recorders.set(key, recorder)
    const begun = recorder.begin()
    this.run(recorder)
    this.attach(recorder, terminal)
    this.publish(source.id, target.windowId)
    await begun
    // A recording that cannot write is refused at once, not stopped by its first tick.
    if (recorder.failed && this.recorders.get(key) === recorder) {
      this.recorders.delete(key)
      await recorder.close()
      await rm(recorder.directory, { recursive: true, force: true })
      this.publish(source.id, target.windowId)
      throw new Error('Could not write the recording')
    }
  }

  /** Stops a recording: saved as an Asset of its window, or, for a dashcam, discarded if asked. */
  async stop(sourceId: string, windowId: string, save = true): Promise<RecordingStop> {
    const recorder = this.recorders.get(windowKey(sourceId, windowId))
    if (!recorder) return { ok: false, reason: 'refused' }
    this.recorders.delete(recorder.key)
    await recorder.close()
    this.publish(sourceId, windowId)
    if (!save && recorder.meta.mode === 'dashcam') {
      await rm(recorder.directory, { recursive: true, force: true })
      return { ok: true, discarded: true }
    }
    return { ok: true, asset: await this.save(recorder, true) }
  }
  /** A dashcam's latest stretch, saved as an Asset while it goes on. */
  async clip(sourceId: string, windowId: string): Promise<RecordingStop> {
    const recorder = this.recorders.get(windowKey(sourceId, windowId))
    if (recorder?.meta.mode !== 'dashcam') return { ok: false, reason: 'refused' }
    await recorder.flush()
    return { ok: true, asset: await this.save(recorder, false) }
  }
  /** A dashcam goes on as a normal recording, its latest stretch the recording's beginning. */
  async convert(sourceId: string, windowId: string) {
    const recorder = this.recorders.get(windowKey(sourceId, windowId))
    if (recorder?.meta.mode !== 'dashcam') return false
    recorder.meta.mode = 'normal'
    await recorder.persist()
    this.publish(sourceId, windowId)
    return true
  }
  /** A normal recording near its cap goes on past it; only a full disk stops it now. */
  async unlimited(sourceId: string, windowId: string) {
    const recorder = this.recorders.get(windowKey(sourceId, windowId))
    if (recorder?.meta.mode !== 'normal') return false
    recorder.meta.unlimited = true
    recorder.nearCap = false
    await recorder.persist()
    this.publish(sourceId, windowId)
    return true
  }

  private attach(recorder: Recorder, terminal: LiveTerminal) {
    if (recorder.terminal === terminal || terminal.closed || this.stopping) return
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
    const timer = setTimeout(
      () => void this.tryOpen(recorder),
      REOPEN_MS[Math.min(attempt, REOPEN_MS.length - 1)],
    )
    timer.unref()
    recorder.reopening = { timer, attempt }
  }
  private async tryOpen(recorder: Recorder) {
    if (this.stopping || this.recorders.get(recorder.key) !== recorder || recorder.terminal) return
    const source = this.options.store.get<Source>('source', recorder.meta.sourceId)
    if (!source) return void (await this.end(recorder, true))
    try {
      this.attach(recorder, await this.options.terminals.open(source, recorder.target))
    } catch {
      // A window its source lists no longer is gone for good; anything else may come back.
      const listing = await (this.options.resources ?? listResources)(source).catch(() => undefined)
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

  /**
   * A recording that ends without being asked: a normal one is saved, a dashcam is dropped with
   * its window, as there is nothing left to save it from.
   */
  private async end(recorder: Recorder, removed: boolean) {
    if (this.recorders.get(recorder.key) !== recorder) return
    this.recorders.delete(recorder.key)
    if (removed && recorder.meta.mode === 'normal') recorder.exit()
    await recorder.close()
    this.publish(recorder.meta.sourceId, recorder.meta.windowId)
    if (recorder.meta.mode === 'dashcam')
      return void (await rm(recorder.directory, { recursive: true, force: true }))
    // A save that fails leaves the recording on disk: the next start saves it.
    await this.save(recorder, true).catch(() =>
      warn('CANVAS_RECORDING', 'recording', { w: logWindow(recorder.meta), state: 'failed' }),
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
    if (recorder.failed) return void (await this.end(recorder, false))
    const settings = this.options.store.settings().recording
    const rotating = recorder.now() - recorder.segments.at(-1)!.at >= segmentMs
    await (rotating ? recorder.rotate() : recorder.flush())
    if (recorder.meta.mode === 'dashcam') {
      if (rotating)
        await recorder.trim({ seconds: settings.dashcamSeconds, bytes: settings.dashcamBytes })
      return
    }
    // A save copies the recording once more, so it stops while the disk still holds that copy.
    if (rotating && (await this.free()) < recorder.bytes + DISK_RESERVE)
      return void (await this.end(recorder, false))
    const state = capState(
      { ms: recorder.duration, bytes: recorder.bytes },
      settings,
      !!recorder.meta.unlimited,
    )
    if (state === 'reached') return void (await this.end(recorder, false))
    const near = state === 'near'
    if (near !== recorder.nearCap) {
      recorder.nearCap = near
      this.publish(recorder.meta.sourceId, recorder.meta.windowId)
    }
  }

  /**
   * Saves the segments as one `.cast` Asset of the window and, when `whole`, removes them. The
   * file is streamed into storage, so a long recording is never held in memory.
   */
  private async save(
    recorder: Recorder,
    whole: boolean,
  ): Promise<{ id: string; name: string; hash: string }> {
    const { meta } = recorder
    const segments = [...recorder.segments]
    const blob = await this.options.assets.beginBlob()
    // The header gives the terminal the first event finds; with no event at all, the first one's.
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
      if (!started) await header(segments[0] ?? { cols: 80, rows: 24, startedAt: meta.startedAt })
      await blob.finish()
    } catch (error) {
      await blob.abort()
      throw error
    }
    const name = recordingName(meta.window, segments[0]?.startedAt ?? meta.startedAt)
    const asset = await blob.commit((hash) =>
      this.options.store.assets.create({
        provenance: { kind: 'recording', sourceId: meta.sourceId, window: meta.window },
        association: { sourceId: meta.sourceId, windowId: meta.windowId },
        pushed: true,
        files: [{ path: name, hash }],
      }),
    )
    if (whole) await rm(recorder.directory, { recursive: true, force: true })
    return { id: asset.id, name, hash: asset.files[0]!.current.hash }
  }

  /**
   * Takes up what the last run left: a normal recording it could not save is saved now, and every
   * dashcam goes on, from where it was, once its window is open again.
   */
  async resume() {
    await mkdir(this.options.directory, { recursive: true, mode: 0o700 })
    for (const entry of await readdir(this.options.directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const directory = join(this.options.directory, entry.name)
      try {
        const meta = JSON.parse(await readFile(join(directory, 'recording.json'), 'utf8')) as Meta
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
          if (segments.length) await this.save(recorder, true)
          else await rm(directory, { recursive: true, force: true })
          continue
        }
        if (!this.options.store.get<Source>('source', meta.sourceId)) {
          await rm(directory, { recursive: true, force: true })
          continue
        }
        this.recorders.set(key, recorder)
        void recorder.rotate()
        this.run(recorder)
        void this.tryOpen(recorder)
      } catch {
        warn('CANVAS_RECORDING', 'recording', { state: 'failed' })
      }
    }
  }

  /** Before the server stops: a normal recording is saved, and a dashcam kept for the next run. */
  async close() {
    this.stopping = true
    const recorders = [...this.recorders.values()]
    this.recorders.clear()
    for (const recorder of recorders) {
      await recorder.close()
      if (recorder.meta.mode === 'normal') await this.save(recorder, true).catch(() => {})
    }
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
  const time = new Date(at)
  const two = (value: number) => String(value).padStart(2, '0')
  const stamp = `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())} ${two(time.getHours())}.${two(time.getMinutes())}.${two(time.getSeconds())}`
  let base = window
    .replace(/[\\/:*?"<>|\x00-\x1f\x7f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  while (Buffer.byteLength(base) > 200) base = base.slice(0, -1)
  return assetPath(`${base || 'Recording'} ${stamp}.cast`)
}
