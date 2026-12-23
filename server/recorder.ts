// One window's recording, on disk as it is recorded: segments of about ten seconds each, which each
// start with a full frame, so a dashcam can drop its oldest and a recording that was cut short by a
// crash is saved when the server next starts.
import { mkdir, open, readdir, readFile, rm, writeFile, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { LiveTerminal } from './live-terminal.ts'
import type { WindowMetadata } from '../shared/window-metadata.ts'
import type { RecordingDescriptor, RecordingMode } from '../shared/recording.ts'
import type { TerminalMode } from '../shared/terminal-theme.ts'
import { logType, logIdentifier } from '../shared/log-line.ts'
import { warn } from './log.ts'
import type { WindowFollower } from './window-follower.ts'
import {
  CastClock,
  CastFrames,
  castHeader,
  castLine,
  readInterval,
  ringTrim,
  withInterval,
  type CastCode,
} from './recording-cast.ts'

/** What a recording keeps of itself on disk, beside its segments. */
export interface RecordingMeta {
  mode: RecordingMode
  input: boolean
  connectionId: string
  runtimeId: string
  terminalId: string
  /** The connection's and window's names when last seen, for a save after either is gone. */
  connection: string
  window: string
  startedAt: number
  unlimited?: boolean
}

/** A segment's first line: the terminal it starts at, and when. */
interface SegmentHead {
  terminalTheme: TerminalMode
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

/** The file that says what a recording is. */
export const metaName = 'recording.json'
const segmentName = (index: number) => `${String(index).padStart(8, '0')}.seg`

/** A segment's events. Its first line is its own; a last one without its newline was cut short. */
const segmentEvents = (text: string) => text.split('\n').slice(1, -1)

/** One window's recording: what it writes, and to which segment. */
export class Recorder {
  readonly segments: Segment[] = []
  private file?: FileHandle
  private pending = ''
  private writes: Promise<void> = Promise.resolve()
  failed = false
  private readonly clock: CastClock
  /** Recording time before the current attachment, and when that began. */
  private base: number
  private since?: number
  private readonly frames: CastFrames
  /** What each agent was last doing, for markers when it changes. */
  private statuses?: Map<string, string>
  nearCap = false
  /** Recording time its viewers were last told its size at, so they hear of it every second. */
  publishedAt = 0
  /** What keeps it recording: the window it follows, and the tick that writes it. */
  follower?: WindowFollower
  timer?: ReturnType<typeof setInterval>

  readonly directory
  readonly meta

  constructor(
    directory: string,
    meta: RecordingMeta,
    size: { cols: number; rows: number },
    /** The recording time of its last event, when it continues one already on disk. */
    at = 0,
  ) {
    this.directory = directory
    this.meta = meta
    this.frames = new CastFrames(size, (code, data) => this.event(code, data))
    this.base = at
    this.clock = new CastClock(at)
  }

  /** Continues a recording on disk, from where its last segment ended. */
  static async resume(directory: string, meta: RecordingMeta) {
    const segments = await readSegments(directory)
    const last = segments.at(-1)
    const recorder = new Recorder(
      directory,
      meta,
      { cols: last?.cols ?? 80, rows: last?.rows ?? 24 },
      last ? last.from + (await recordedIn(directory, last)) : 0,
    )
    recorder.segments.push(...segments)
    return recorder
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
  /** When what it keeps began. */
  get startedAt() {
    return this.segments[0]?.startedAt ?? this.meta.startedAt
  }
  descriptor(): RecordingDescriptor {
    return {
      mode: this.meta.mode,
      startedAt: this.startedAt,
      input: this.meta.input,
      bytes: this.bytes,
      ms: Math.round(this.duration),
      ...(this.nearCap ? { nearCap: true } : {}),
      ...(this.meta.unlimited ? { unlimited: true } : {}),
    }
  }

  /** Records the terminal until disposed; recording time stops while the window is away. */
  attach(terminal: LiveTerminal): Disposable {
    if (this.meta.connection !== terminal.runtime.connectionName) {
      this.meta.connection = terminal.runtime.connectionName
      void this.persist()
    }
    this.since = performance.now()
    this.statuses = undefined
    const attached = new DisposableStack()
    attached.defer(() => {
      // The last screen it was shown is recorded now rather than lost with its frame's timer.
      this.frames.flush()
      this.base = this.now()
      this.since = undefined
    })
    attached.use(terminal.proc.screen.subscribe(({ grid }) => this.frames.show(grid)))
    attached.use(terminal.proc.metadata.subscribe((metadata) => this.metadata(metadata)))
    attached.use(terminal.written.subscribe((data) => this.input(data)))
    return attached
  }

  private event(code: CastCode, data: string) {
    if (this.failed) return
    const line = castLine(this.clock.interval(this.now()), code, data)
    this.pending += line
    this.segments.at(-1)!.bytes += Buffer.byteLength(line)
  }

  /** What was written into the window, kept only when the recording keeps input. */
  private input(data: string) {
    if (this.meta.input && data) this.event('i', data)
  }
  marker(label: string) {
    this.event('m', label)
  }
  /** A marker for each agent whose state changed; the first metadata only sets where they stand. */
  private metadata(metadata: WindowMetadata) {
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
  begin(theme: TerminalMode) {
    this.writes = this.writes
      .then(async () => void (await mkdir(this.directory, { mode: 0o700 })))
      .catch((error) => this.fail(error))
    void this.persist()
    return this.rotate(theme)
  }
  /**
   * Starts the next segment, from a full frame of what it shows. What came before goes to the
   * segment before; the writes stay in order, so nothing is recorded in between or lost.
   */
  rotate(terminalTheme: TerminalMode) {
    const text = this.pending
    this.pending = ''
    const index = (this.segments.at(-1)?.index ?? -1) + 1
    const head: SegmentHead = {
      terminalTheme,
      ...this.frames.size,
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
    this.frames.restart()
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
      w: logIdentifier(this.meta.terminalId),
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
      .then(() => writeFile(join(this.directory, metaName), meta, { mode: 0o600 }))
      .catch((error) => this.fail(error)))
  }
  /**
   * Writes its segments as one cast, a segment at a time, so a long recording is never held in
   * memory. False if it has no event.
   */
  async writeCast(write: (text: string) => Promise<void>) {
    let started = false
    for (const segment of [...this.segments]) {
      // A dashcam may drop its oldest segment while a copy of it is being saved.
      const text = await readFile(join(this.directory, segmentName(segment.index)), 'utf8').catch(
        () => '',
      )
      const events = segmentEvents(text)
      if (!events.length) continue
      if (!started) {
        started = true
        // The header gives the terminal the first event finds, and that event starts the
        // recording, whatever came before it.
        await write(
          castHeader({
            cols: segment.cols,
            rows: segment.rows,
            timestamp: Math.floor(segment.startedAt / 1000),
            title: this.meta.window,
            theme: segment.terminalTheme,
          }),
        )
        events[0] = withInterval(events[0]!, 0)
      }
      await write(events.join('\n') + '\n')
    }
    return started
  }
  /** Stops writing; what is on disk stays. */
  async close() {
    clearInterval(this.timer)
    this.follower?.[Symbol.dispose]()
    await this.flush()
    await (this.writes = this.writes
      .then(async () => {
        await this.file?.close()
        this.file = undefined
      })
      .catch(() => {}))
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
    // One cut short before its first line holds nothing, and its name is the next segment's.
    if (end < 0) {
      await rm(join(directory, name))
      continue
    }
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
  const text = await readFile(join(directory, segmentName(segment.index)), 'utf8')
  return segmentEvents(text).reduce(
    (total, line) => total + Math.round((readInterval(line)?.interval ?? 0) * 1000),
    0,
  )
}
