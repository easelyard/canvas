// Recordings of windows: one recorder per window, in one of two modes.
//
// - A normal recording keeps everything from its start until it is stopped, and is saved as an
//   Asset of its window. It stops and saves itself at the global caps (shared/settings.ts) unless a
//   viewer told it to go on, and in any case while the disk can still hold its save.
// - A dashcam keeps only the latest stretch, by the global dashcam caps. A viewer may save a copy
//   of it, turn it into a normal recording whose head it becomes, or stop it. It stays on across
//   restarts of the server.
//
// The seam is the window's live terminal (live-terminal.ts): the recorder takes the grid Canvas
// composed for it, as every browser does, and everything written into the window. A recorded
// window is held open with no browser on it; if it closes for any reason but its removal, the
// recorder pauses and opens it again. Its clock stops meanwhile, so neither a lost connection nor
// a restart leaves a gap in what it recorded.
//
// The browsers on a window hold its recording's state, as they hold its capture: sent to each as
// it joins, and to all of them when it changes.
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import type { AssetStore } from './assets.ts'
import { assetPath } from './asset-records.ts'
import type { Store } from './state.ts'
import type { TerminalManager } from './terminals.ts'
import type {
  RecordingDescriptor,
  RecordingMode,
  RecordingState,
  RecordingStop,
} from '../shared/recording.ts'
import { assetNameValue } from '../shared/assets.ts'
import { logIdentifier } from '../shared/log-line.ts'
import { warn } from './log.ts'
import { WindowFollower } from './window-follower.ts'
import { metaName, Recorder, type RecordingMeta } from './recorder.ts'
import { capState } from './recording-cast.ts'

/** How long a segment runs before the next one starts with a full frame. */
const SEGMENT_MS = 10_000
/** How often a recording writes what it holds and looks at its caps. */
const TICK_MS = 1000
/** How often its viewers are told its elapsed time and size, for a stop dialog to show them. */
const PUBLISH_MS = 1000
/** Free space a save leaves for everything else: a recording stops while it can still be saved. */
const DISK_RESERVE = 256 * 1024 * 1024
/** How long a recorder waits to open its window again, doubling up to the last. */
const REOPEN_MS = [2_000, 4_000, 8_000, 15_000, 30_000, 60_000]

const refusals = {
  'recording-active': 'This terminal is already being recorded',
  'live-active': 'This terminal is being streamed',
  'recording-disk-full': 'Not enough disk space to record',
  'recording-unavailable': 'This terminal cannot be recorded now',
} as const
/** A recording refused, by a code each browser says in its own language. */
export class RecordingError extends Error {
  readonly reason

  constructor(reason: keyof typeof refusals) {
    super(refusals[reason])
    this.reason = reason
  }
}

/** What a terminal needs of Canvas's terminals: to open a window, and to tell its viewers. */
export type RecordingTerminals = Pick<
  TerminalManager,
  'open' | 'opened' | 'windowState' | 'publish' | 'announce'
>

/**
 * Every recording, its files and its Assets. Recordings start and stop at the request of a browser
 * (routes/recording.ts); anything else that wants a moment marked in one calls `mark`.
 */
export class RecordingService {
  private readonly recorders = new Map<string, Recorder>()
  /** Saves under way, which the server waits for before it stops. */
  private readonly saving = new Set<Promise<unknown>>()
  /** In-flight dashcam clip saves per recorder, awaited before deleting its directory. */
  private readonly clips = new Map<Recorder, Set<Promise<unknown>>>()
  private stopping = false
  private readonly options

  constructor(options: {
    store: Store
    assets: AssetStore
    terminals: RecordingTerminals
    /** Whether a window is being streamed: it is recorded or streamed, never both. */
    streamed(terminalId: string): boolean
    /** Where recordings are written as they are made, beside the rest of Canvas's data. */
    directory: string
    /** Bytes free on the disk that holds `directory`. */
    freeSpace?(directory: string): Promise<number>
    segmentMs?: number
    tickMs?: number
    reopenMs?: readonly number[]
  }) {
    this.options = options
    options.terminals.windowState({
      message: (terminalId) => this.state(terminalId),
    })
  }

  private state(terminalId: string): RecordingState {
    return {
      type: 'recording',
      recording: this.recorders.get(terminalId)?.descriptor() ?? null,
    }
  }
  private publish(terminalId: string) {
    void this.options.terminals.publish(terminalId, this.state(terminalId))
  }
  /** The window's recording, as its viewers see it. */
  current(terminalId: string): RecordingDescriptor | null {
    return this.state(terminalId).recording
  }
  /** A moment worth finding again in the window's recording, if it has one: a takeover, say. */
  mark(terminalId: string, label: string) {
    this.recorders.get(terminalId)?.marker(label)
  }

  private async free() {
    return this.options.freeSpace
      ? this.options.freeSpace(this.options.directory)
      : await statfs(this.options.directory).then((disk) => disk.bavail * disk.bsize)
  }

  async start(terminalId: string, mode: RecordingMode, input: boolean) {
    this.requireFree(terminalId)
    await mkdir(this.options.directory, { recursive: true, mode: 0o700 })
    if ((await this.free()) < DISK_RESERVE) throw new RecordingError('recording-disk-full')
    const terminal = await this.options.terminals.open(terminalId)
    // From here on nothing waits until the recorder is the window's, so two starts make one.
    this.requireFree(terminalId)
    const recorder = new Recorder(
      join(this.options.directory, randomUUID()),
      {
        mode,
        input,
        connectionId: terminal.connectionId,
        runtimeId: terminal.runtimeId,
        terminalId,
        connection: terminal.runtime.connectionName,
        window: terminal.name ?? this.options.store.directory.require(terminalId).name,
        startedAt: Date.now(),
      },
      { cols: terminal.cols, rows: terminal.rows },
    )
    this.recorders.set(terminalId, recorder)
    const begun = recorder.begin(this.options.store.settings().terminalTheme)
    this.run(recorder).take(terminal)
    this.publish(terminalId)
    await begun
    // A recording that cannot write is refused at once, not stopped by its first tick.
    if (recorder.failed && this.recorders.get(terminalId) === recorder) {
      this.recorders.delete(terminalId)
      await recorder.close()
      await rm(recorder.directory, { recursive: true, force: true })
      this.publish(terminalId)
      throw new RecordingError('recording-unavailable')
    }
  }
  private requireFree(terminalId: string) {
    if (this.stopping) throw new RecordingError('recording-unavailable')
    if (this.recorders.has(terminalId)) throw new RecordingError('recording-active')
    if (this.options.streamed(terminalId)) throw new RecordingError('live-active')
  }
  /** Runs a save the server waits for if it stops meanwhile. */
  private track<T>(save: Promise<T>): Promise<T> {
    this.saving.add(save)
    void save.finally(() => this.saving.delete(save)).catch(() => {})
    return save
  }

  private async drainClips(recorder: Recorder) {
    const pending = this.clips.get(recorder)
    if (pending?.size) await Promise.allSettled([...pending])
  }

  /**
   * Stops a recording: saved as an Asset of its window, or discarded if asked. One that recorded
   * nothing at all is discarded either way.
   */
  stop(terminalId: string, save = true): Promise<RecordingStop> {
    const recorder = this.recorders.get(terminalId)
    if (!recorder) return Promise.resolve({ ok: false, reason: 'refused' })
    this.recorders.delete(recorder.meta.terminalId)
    return this.track(
      (async (): Promise<RecordingStop> => {
        await recorder.close()
        this.publish(terminalId)
        const asset = save ? await this.save(recorder) : undefined
        await this.drainClips(recorder)
        await rm(recorder.directory, { recursive: true, force: true })
        return asset ? { ok: true, asset } : { ok: true, discarded: true }
      })(),
    )
  }
  /** A dashcam's latest stretch, saved as an Asset while it goes on. */
  async clip(terminalId: string): Promise<RecordingStop> {
    const recorder = this.recorders.get(terminalId)
    if (recorder?.meta.mode !== 'dashcam') return { ok: false, reason: 'refused' }
    const run = (async () => {
      await recorder.flush()
      return this.save(recorder)
    })()
    const active = this.clips.get(recorder) ?? new Set<Promise<unknown>>()
    active.add(run)
    this.clips.set(recorder, active)
    void run
      .finally(() => {
        active.delete(run)
        if (!active.size && this.clips.get(recorder) === active) this.clips.delete(recorder)
      })
      .catch(() => {})
    const asset = await this.track(run)
    return asset ? { ok: true, asset } : { ok: false, reason: 'refused' }
  }
  /** A dashcam goes on as a normal recording, its latest stretch the recording's beginning. */
  async convert(terminalId: string) {
    const recorder = this.recorders.get(terminalId)
    if (recorder?.meta.mode !== 'dashcam') return false
    recorder.meta.mode = 'normal'
    await recorder.persist()
    this.publish(terminalId)
    return true
  }
  /** A normal recording near its cap goes on past it; only a full disk stops it now. */
  async unlimited(terminalId: string) {
    const recorder = this.recorders.get(terminalId)
    if (recorder?.meta.mode !== 'normal') return false
    recorder.meta.unlimited = true
    recorder.nearCap = false
    await recorder.persist()
    this.publish(terminalId)
    return true
  }

  /** A recording that fails with no one asking says so, once, to every browser. */
  private fail(recorder: Recorder) {
    this.options.terminals.announce({
      kind: 'failure',
      connectionId: recorder.meta.connectionId,
      runtimeId: recorder.meta.runtimeId,
      terminalId: recorder.meta.terminalId,
      failure: 'recording',
    })
    return this.end(recorder, false)
  }

  /**
   * A recording that ends without being asked: a normal one is saved, a dashcam is dropped with
   * its window, as there is nothing left to save it from.
   */
  private end(recorder: Recorder, removed: boolean) {
    if (this.recorders.get(recorder.meta.terminalId) !== recorder) return Promise.resolve()
    this.recorders.delete(recorder.meta.terminalId)
    if (removed && recorder.meta.mode === 'normal') recorder.exit()
    return this.track(
      (async () => {
        await recorder.close()
        this.publish(recorder.meta.terminalId)
        if (recorder.meta.mode === 'normal') await this.save(recorder)
        await this.drainClips(recorder)
        await rm(recorder.directory, { recursive: true, force: true })
      })().catch(() =>
        // A save that failed leaves the recording on disk: the next start saves it.
        warn('CANVAS_RECORDING', 'recording', {
          w: logIdentifier(recorder.meta.terminalId),
          state: 'failed',
        }),
      ),
    )
  }

  /** Follows the recording's window, and writes, rotates, trims and checks it on one tick. */
  private run(recorder: Recorder): WindowFollower {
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
    return (recorder.follower = new WindowFollower({
      terminalId: recorder.meta.terminalId,
      store: this.options.store,
      terminals: this.options.terminals,
      delays: this.options.reopenMs ?? REOPEN_MS,
      attach: (terminal) => recorder.attach(terminal),
      removed: () => void this.end(recorder, true),
    }))
  }
  private async tick(recorder: Recorder, segmentMs: number) {
    if (this.recorders.get(recorder.meta.terminalId) !== recorder) return
    if (recorder.failed) return void (await this.fail(recorder))
    const { recording: settings, terminalTheme } = this.options.store.settings()
    const now = recorder.now()
    const rotating = now - recorder.segments.at(-1)!.at >= segmentMs
    await (rotating ? recorder.rotate(terminalTheme) : recorder.flush())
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
      this.publish(recorder.meta.terminalId)
    }
  }

  /** Saves it as a `.cast` Asset of its window. A recording with no event at all is not saved. */
  private async save(
    recorder: Recorder,
  ): Promise<{ id: string; name: string; hash: string } | undefined> {
    const { meta, startedAt } = recorder
    const blob = await this.options.assets.beginBlob()
    try {
      if (!(await recorder.writeCast((text) => blob.write(Buffer.from(text)))))
        return void (await blob.abort())
      await blob.finish()
    } catch (error) {
      await blob.abort()
      throw error
    }
    const name = recordingName(meta.window, startedAt)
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
          terminalId: meta.terminalId,
        },
        pushedBy: meta.connectionId,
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
      const meta = await readFile(join(directory, metaName), 'utf8')
        .then((text) => JSON.parse(text) as RecordingMeta)
        .catch(() => undefined)
      if (!meta) {
        await rm(directory, { recursive: true, force: true }).catch(() => {})
        continue
      }
      try {
        const recorder = await Recorder.resume(directory, meta)
        const { terminalId } = meta
        if (meta.mode === 'normal' || this.recorders.has(terminalId)) {
          await this.save(recorder)
          await rm(directory, { recursive: true, force: true })
          continue
        }
        if (!this.options.store.directory.find(meta.terminalId)) {
          await rm(directory, { recursive: true, force: true })
          continue
        }
        this.recorders.set(terminalId, recorder)
        void recorder.rotate(this.options.store.settings().terminalTheme)
        void this.run(recorder).open()
      } catch {
        // It stays on disk for the next start to try again.
        warn('CANVAS_RECORDING', 'recording', {
          w: logIdentifier(meta.terminalId),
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

/** `<window name> <local time>.cast`, a name every system can keep. */
function recordingName(window: string, at: number): string {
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
