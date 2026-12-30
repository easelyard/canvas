// Push runtime changes to browsers. Only the directory persists between subscriptions.
import { hash } from 'node:crypto'
import type { RuntimeStatus } from '../shared/status.ts'
import type { WindowProgress } from '../shared/window-metadata.ts'
import { Events } from './channels.ts'
import { ConnectionOffline } from './connect.ts'
import type { RuntimeListing, RuntimeSnapshot } from './runtime.ts'
import { topology, publicTopology, withProgress, runtimeFailureStatus } from './runtimes.ts'
import type { FollowListener, Following } from './runtime-follow.ts'
import { readMark } from './sequence.ts'
import { connectionKey, type RuntimeConnection, type Connection, type Runtime } from './model.ts'
import type { Store } from './state.ts'

/** How long the watches outlast the last browser, as an open terminal does. */
const GRACE_MS = 20_000
// When it was read is no news by itself.
const digestOf = (view: RuntimeSnapshot) =>
  hash('sha256', JSON.stringify({ ...view, readAt: 0, readSequence: 0 }), 'base64')

interface Watched {
  connection: Connection
  runtime: RuntimeConnection
  key: string
  following: Following
  /** The latest projected listing for this runtime, replayed to newly connected streams. */
  last?: RuntimeSnapshot
  /** The digest of what was last pushed; none when the next reading is pushed whatever it is. */
  sent?: string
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
    graceMs?: number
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
  /** Cached latest listings for active watched runtimes, for replaying to a newly opened stream. */
  current(): RuntimeSnapshot[] {
    const listings: RuntimeSnapshot[] = []
    for (const entry of this.watched.values())
      if (entry.last && !entry.following.closed) listings.push(entry.last)
    return listings
  }
  /** The last known status of an actively watched runtime, or undefined when unwatched. */
  statusOf(runtimeId: string): RuntimeStatus | undefined {
    const entry = this.watched.get(runtimeId)
    if (!entry || entry.following.closed) return undefined
    return entry.last?.status
  }
  /** Aborts any in-flight runtime start on a connection whose host link dropped. */
  connectionOffline(connectionId: string) {
    for (const [id, active] of this.starting)
      if (active.connectionId === connectionId) {
        this.starting.delete(id)
        active.controller.abort(new ConnectionOffline())
      }
  }
  /**
   * Coalesces concurrent start requests for the same runtime, broadcasts `starting` across all
   * tabs, suppresses transient offline watcher noise while starting, and settles cleanly on exit.
   */
  start(
    runtime: RuntimeConnection,
    run: (runtime: RuntimeConnection, signal: AbortSignal) => Promise<void>,
    read: (runtime: RuntimeConnection) => Promise<RuntimeSnapshot | undefined>,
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
        const mark = readMark()
        this.publish(entry, {
          status: 'starting',
          readAt: mark.at,
          readSequence: mark.sequence,
          spaces: [],
        })
      }
      try {
        await run(runtime, controller.signal)
        if (controller.signal.aborted) {
          if (controller.signal.reason instanceof ConnectionOffline) throw controller.signal.reason
          return undefined
        }
        return await read(runtime)
      } catch (error) {
        if (this.starting.get(runtime.id)?.controller === controller)
          this.starting.delete(runtime.id)
        if (!controller.signal.aborted) {
          const current = this.watched.get(runtime.id)
          if (current?.key === key) {
            const mark = readMark()
            this.publish(current, {
              status: runtimeFailureStatus(error),
              error: error instanceof Error ? error.message : 'Failed to start runtime',
              readAt: mark.at,
              readSequence: mark.sequence,
              spaces: [],
            })
          }
        }
        if (controller.signal.aborted && controller.signal.reason instanceof ConnectionOffline)
          throw controller.signal.reason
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
        if (renamed) known.following.refresh()
        continue
      }
      if (known && known.key !== key) this.cancelStart(runtime.id)
      known?.following[Symbol.dispose]()
      this.watch(connection, runtime, key)
    }
  }
  private watch(connection: Connection, runtime: RuntimeConnection, key: string) {
    const entry = { connection, runtime, key } as Watched
    this.watched.set(runtime.id, entry)
    entry.following = this.options.follow(runtime, {
      snapshot: (listing, read) =>
        this.publish(entry, {
          status: 'online',
          readAt: read.at,
          readSequence: read.sequence,
          ...listing,
        }),
      failed: (error) => {
        if (this.watched.get(runtime.id) !== entry) return
        const activeStart = this.starting.get(runtime.id)
        if (activeStart?.key === entry.key) {
          if (error instanceof ConnectionOffline) {
            this.starting.delete(runtime.id)
            activeStart.controller.abort(error)
          } else {
            return
          }
        }
        const read = readMark()
        this.publish(entry, {
          status: runtimeFailureStatus(error),
          error: error.message,
          readAt: read.at,
          readSequence: read.sequence,
          spaces: [],
        })
      },
    })
  }
  /** Something Canvas adds to the connection's listing changed. */
  refresh(connectionId: string) {
    for (const entry of this.watched.values())
      if (entry.connection.id === connectionId) entry.following.refresh()
  }
  /** Wakes every watched runtime to re-read or retry out of backoff immediately. */
  refreshAll() {
    for (const entry of this.watched.values()) entry.following.wake()
  }
  /**
   * A browser read this listing directly. If it is at least as new as the cached reading, update
   * the cache and broadcast to other open streams when its content changed.
   */
  answered(view: RuntimeSnapshot) {
    const entry = this.watched.get(view.id)
    if (!entry) return
    if (entry.last && view.readAt < entry.last.readAt) return
    entry.last = view
    const digest = digestOf(view)
    if (digest === entry.sent) return
    entry.sent = digest
    this.changes.emit(view)
  }
  private publish(entry: Watched, listed: Omit<RuntimeSnapshot, 'id' | 'name' | 'runtime'>) {
    if (this.watched.get(entry.runtime.id) !== entry) return
    const { runtime } = entry
    const view = topology(
      this.options.store,
      runtime,
      this.options.project(runtime, {
        id: runtime.id,
        runtime: runtime.runtime,
        name: runtime.name,
        ...listed,
      }),
    )
    const projected = publicTopology(withProgress(view, this.options.progress(runtime.id)))
    if (entry.last && projected.readAt < entry.last.readAt) return
    entry.last = projected
    const digest = digestOf(projected)
    if (digest === entry.sent) return
    entry.sent = digest
    this.changes.emit(projected)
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
    for (const entry of ending) entry.following[Symbol.dispose]()
  }
  [Symbol.dispose]() {
    this.closed = true
    clearTimeout(this.grace)
    this.stop()
    this.changes[Symbol.dispose]()
  }
}
