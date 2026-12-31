// Push runtime changes to browsers. Only the directory persists between subscriptions.
import { hash } from 'node:crypto'
import type { RuntimeStatus } from '../shared/status.ts'
import type { WindowProgress } from '../shared/window-metadata.ts'
import { Events } from './channels.ts'
import { ConnectionOffline } from './connect.ts'
import type { RuntimeListing, RuntimeSnapshot } from './runtime.ts'
import { topology, publicTopology, withProgress } from './runtimes.ts'
import type { FollowListener, Following } from './runtime-follow.ts'
import { nextSequence, type ReadMark } from './sequence.ts'
import { connectionKey, type RuntimeConnection, type Connection, type Runtime } from './model.ts'
import type { Store } from './state.ts'

/** How long the watches outlast the last browser, as an open terminal does. */
const GRACE_MS = 20_000
/** How long a start waits for its watch to report its first reading. */
const SETTLE_MS = 15_000
// When it was read is no news by itself, nor is the revision that numbers the publication.
const digestOf = (view: RuntimeSnapshot) =>
  hash('sha256', JSON.stringify({ ...view, readAt: 0, readSequence: 0, revision: 0 }), 'base64')

interface Watched {
  connection: Connection
  runtime: RuntimeConnection
  key: string
  following: Following
  /** The last successful reading. */
  listing?: RuntimeListing & ReadMark
  /** Why the last attempt failed, until one reads again. */
  failure?: string
  starting?: AbortController
  /** The latest published snapshot and the digest of what it says. */
  snapshot?: RuntimeSnapshot
  digest?: string
  /** Resolve when this runtime next reads or fails, for callers waiting on it. */
  outcomes: Set<PromiseWithResolvers<void>>
}

interface StartingRuntime {
  connectionId: string
  key: string
  controller: AbortController
  promise: Promise<RuntimeSnapshot | undefined>
}

export class ConnectionWatchers implements Disposable {
  readonly changes = new Events<RuntimeSnapshot>()
  private readonly watched = new Map<string, Watched>()
  private readonly starting = new Map<string, StartingRuntime>()
  private viewers = 0
  private running = false
  private closed = false
  private grace?: ReturnType<typeof setTimeout>
  private readonly options

  constructor(options: {
    store: Store
    follow(connection: RuntimeConnection, listener: FollowListener<RuntimeListing>): Following
    /** Adds what Canvas itself knows of the runtime's windows. */
    project(connection: RuntimeConnection, view: RuntimeSnapshot): RuntimeSnapshot
    progress(runtimeId: string): ReadonlyMap<string, WindowProgress>
    /** Whether the Connection has a foreground machine link right now. */
    online(connectionId: string): boolean
    graceMs?: number
    settleMs?: number
  }) {
    this.options = options
  }

  /** A browser listens until disposed. Already-cached runtimes are replayed via `current()`. */
  view(): Disposable {
    this.viewers++
    clearTimeout(this.grace)
    if (!this.closed) {
      this.running = true
      this.sync()
    }
    let left = false
    return {
      [Symbol.dispose]: () => {
        if (left) return
        left = true
        if (--this.viewers || this.closed) return
        this.grace = setTimeout(() => this.stop(), this.options.graceMs ?? GRACE_MS)
        this.grace.unref()
      },
    }
  }
  /** Cached latest listings for watched runtimes, for replaying to a newly opened stream. */
  current(): RuntimeSnapshot[] {
    const listings: RuntimeSnapshot[] = []
    for (const entry of this.watched.values())
      if (entry.snapshot && !entry.following.closed) listings.push(entry.snapshot)
    return listings
  }
  /** The latest published snapshot of a watched runtime, or undefined before one exists. */
  latest(runtimeId: string): RuntimeSnapshot | undefined {
    return this.watched.get(runtimeId)?.snapshot
  }
  /** The Connection's foreground registered or dropped (or was replaced). */
  connectionChanged(connectionId: string, online: boolean) {
    for (const entry of this.watched.values()) {
      if (entry.connection.id !== connectionId) continue
      if (online) {
        entry.following.restart()
        continue
      }
      for (const [id, active] of this.starting)
        if (active.connectionId === connectionId) {
          this.starting.delete(id)
          const activeEntry = this.watched.get(id)
          if (activeEntry?.starting === active.controller) activeEntry.starting = undefined
          active.controller.abort(new ConnectionOffline())
        }
      this.publish(entry)
      this.outcome(entry)
    }
  }
  /**
   * Starts a runtime, coalescing concurrent requests, publishing `starting` across tabs and
   * settling on the watch's first reading or failure.
   */
  start(
    runtime: RuntimeConnection,
    run: (runtime: RuntimeConnection, signal: AbortSignal) => Promise<void>,
  ): Promise<RuntimeSnapshot | undefined> {
    if (this.closed) return Promise.resolve(undefined)
    const key = connectionKey(runtime)
    const existing = this.starting.get(runtime.id)
    if (existing?.key === key) return existing.promise
    existing?.controller.abort()
    const controller = new AbortController()
    const active: StartingRuntime = {
      connectionId: runtime.connectionId,
      key,
      controller,
      promise: Promise.resolve(undefined),
    }
    this.starting.set(runtime.id, active)
    const lease = this.view()
    const promise = (async () => {
      const entry = this.watched.get(runtime.id)
      if (entry?.key === key) {
        entry.starting = controller
        this.publish(entry)
      }
      try {
        await run(runtime, controller.signal)
        controller.signal.throwIfAborted()
        const current = this.watched.get(runtime.id)
        if (current?.key !== key || current.starting !== controller) return undefined
        const outcome = this.nextOutcome(current)
        current.following.restart()
        const settled = await this.settle(current, outcome, controller.signal)
        controller.signal.throwIfAborted()
        if (this.watched.get(runtime.id) !== current || current.starting !== controller)
          return undefined
        if (settled === 'timeout') {
          current.failure = 'Runtime did not report a reading'
          current.starting = undefined
          this.publish(current)
          throw new Error(current.failure)
        }
        current.starting = undefined
        this.publish(current)
        return current.snapshot
      } catch (error) {
        this.rejectStart(runtime.id, key, controller, error)
        throw error
      } finally {
        if (this.starting.get(runtime.id)?.controller === controller)
          this.starting.delete(runtime.id)
        lease[Symbol.dispose]()
      }
    })()
    active.promise = promise
    return promise
  }
  private rejectStart(runtimeId: string, key: string, controller: AbortController, error: unknown) {
    if (this.starting.get(runtimeId)?.controller === controller) this.starting.delete(runtimeId)
    const current = this.watched.get(runtimeId)
    if (current?.key !== key || current.starting !== controller) return
    current.starting = undefined
    if (!controller.signal.aborted && !(error instanceof ConnectionOffline))
      current.failure = (error instanceof Error ? error.message : '') || 'Failed to start runtime'
    this.publish(current)
  }
  /** Restarts the runtime's watch and returns its snapshot once the fresh reading or failure lands. */
  async read(
    runtime: RuntimeConnection,
    signal?: AbortSignal,
  ): Promise<RuntimeSnapshot | undefined> {
    if (this.closed) return undefined
    const lease = this.view()
    try {
      const entry = this.watched.get(runtime.id)
      if (!entry) return undefined
      const outcome = this.nextOutcome(entry)
      entry.following.restart()
      await this.settle(entry, outcome, signal)
      return this.watched.get(runtime.id) === entry ? entry.snapshot : undefined
    } finally {
      lease[Symbol.dispose]()
    }
  }
  /** The connections were edited. */
  sync() {
    if (!this.running) return
    const runtimes = this.options.store.list<Runtime>('runtime').flatMap((item) => {
      const resolved = this.options.store.resolveRuntime(item.id)
      if (!resolved) return []
      return [
        {
          connection: resolved.connection,
          runtime: resolved.runtime,
          key: connectionKey(resolved.runtime),
        },
      ]
    })
    const present = new Set(runtimes.map(({ runtime }) => runtime.id))
    for (const [id, entry] of this.watched)
      if (!present.has(id)) {
        this.watched.delete(id)
        this.cancelStart(id)
        this.outcome(entry)
        entry.following[Symbol.dispose]()
      }
    for (const { connection, runtime, key } of runtimes) {
      const known = this.watched.get(runtime.id)
      // A watch whose connections were released ends for good, as when an edit failed to save.
      if (known?.key === key && !known.following.closed) {
        const renamed =
          known.connection.name !== connection.name || known.runtime.name !== runtime.name
        known.connection = connection
        known.runtime = runtime
        if (renamed) {
          known.following.refresh()
          this.publish(known)
        }
        continue
      }
      if (known && known.key !== key) this.cancelStart(runtime.id)
      if (known) this.outcome(known)
      known?.following[Symbol.dispose]()
      this.watch(connection, runtime, key)
    }
  }
  private watch(connection: Connection, runtime: RuntimeConnection, key: string) {
    const entry = { connection, runtime, key, outcomes: new Set() } as Watched
    this.watched.set(runtime.id, entry)
    entry.following = this.options.follow(runtime, {
      snapshot: (listing, read) => {
        if (this.watched.get(runtime.id) !== entry) return
        entry.listing = { ...listing, ...read }
        entry.failure = undefined
        this.publish(entry)
        this.outcome(entry)
      },
      failed: (error) => {
        if (this.watched.get(runtime.id) !== entry) return
        entry.failure = error.message || 'Connection failed'
        this.publish(entry)
        this.outcome(entry)
      },
    })
    // An offline connection is known before any read is attempted.
    if (!this.options.online(connection.id)) this.publish(entry)
  }
  /** Something Canvas adds to the connection's listing changed. */
  refresh(connectionId: string) {
    for (const entry of this.watched.values())
      if (entry.connection.id === connectionId) entry.following.refresh()
  }
  /** Reads every watched runtime again now. */
  refreshAll() {
    for (const entry of this.watched.values()) entry.following.refresh()
  }
  private nextOutcome(entry: Watched) {
    const outcome = Promise.withResolvers<void>()
    entry.outcomes.add(outcome)
    return outcome
  }
  private outcome(entry: Watched) {
    for (const outcome of entry.outcomes) outcome.resolve()
    entry.outcomes.clear()
  }
  private async settle(
    entry: Watched,
    outcome: PromiseWithResolvers<void>,
    signal?: AbortSignal,
  ): Promise<'outcome' | 'timeout' | 'aborted'> {
    if (signal?.aborted) return 'aborted'
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), this.options.settleMs ?? SETTLE_MS)
      timer.unref()
    })
    let onAbort: (() => void) | undefined
    const aborted = signal
      ? new Promise<'aborted'>((resolve) => {
          onAbort = () => resolve('aborted')
          signal.addEventListener('abort', onAbort, { once: true })
        })
      : undefined
    try {
      return await Promise.race([
        outcome.promise.then(() => 'outcome' as const),
        timeout,
        ...(aborted ? [aborted] : []),
      ])
    } finally {
      clearTimeout(timer)
      if (onAbort) signal?.removeEventListener('abort', onAbort)
      entry.outcomes.delete(outcome)
    }
  }
  private publish(entry: Watched) {
    if (this.watched.get(entry.runtime.id) !== entry) return
    const view = this.describe(entry)
    if (!view) return
    const digest = digestOf(view)
    if (entry.snapshot && digest === entry.digest) {
      entry.snapshot = { ...view, revision: entry.snapshot.revision }
      return
    }
    const snapshot: RuntimeSnapshot = { ...view, revision: nextSequence() }
    entry.snapshot = snapshot
    entry.digest = digest
    this.changes.emit(snapshot)
  }
  /** The runtime's current state: presence, an explicit start, the last failure, else the reading. */
  private describe(entry: Watched): RuntimeSnapshot | undefined {
    const { runtime, connection } = entry
    const online = this.options.online(connection.id)
    let status: RuntimeStatus
    let error: string | undefined
    if (!online) status = 'disconnected'
    else if (entry.starting) status = 'starting'
    else if (entry.failure !== undefined) {
      status = 'offline'
      error = entry.failure
    } else if (entry.listing) status = 'online'
    // Online, without a reading or a failure to report: wait for the watch's first outcome.
    else return undefined
    const listing = entry.listing
    const spaces =
      status === 'online'
        ? (listing?.spaces ?? [])
        : status === 'starting'
          ? (listing?.spaces ?? [])
          : []
    const view: RuntimeSnapshot = {
      id: runtime.id,
      runtime: runtime.runtime,
      name: runtime.name,
      status,
      ...(error ? { error } : {}),
      ...(listing?.serverVersion ? { serverVersion: listing.serverVersion } : {}),
      readAt: listing?.at ?? 0,
      readSequence: listing?.sequence ?? 0,
      revision: 0,
      spaces,
    }
    return publicTopology(
      withProgress(
        topology(this.options.store, runtime, this.options.project(runtime, view)),
        this.options.progress(runtime.id),
      ),
    )
  }
  private cancelStart(runtimeId: string) {
    const active = this.starting.get(runtimeId)
    if (!active) return
    this.starting.delete(runtimeId)
    active.controller.abort()
  }
  private stop() {
    this.running = false
    for (const active of this.starting.values()) active.controller.abort()
    this.starting.clear()
    const ending = [...this.watched.values()]
    this.watched.clear()
    for (const entry of ending) {
      this.outcome(entry)
      entry.following[Symbol.dispose]()
    }
  }
  [Symbol.dispose]() {
    this.closed = true
    clearTimeout(this.grace)
    this.stop()
    this.changes[Symbol.dispose]()
  }
}
