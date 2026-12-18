// What every connection lists, pushed while a browser listens. The runtimes say when to read; the
// server keeps no copy, only a digest so that a read which found nothing new is not sent.
import { hash } from 'node:crypto'
import { Events } from './channels.ts'
import {
  publicResources,
  runtimeFailureStatus,
  type RuntimeListing,
  type RuntimeResource,
} from './runtimes.ts'
import type { FollowListener, Following } from './runtime-follow.ts'
import { readMark } from './sequence.ts'
import {
  connectionKey,
  type RuntimeConnection,
  type Connection,
  type Runtime,
  type Store,
} from './state.ts'

/** How long the watches outlast the last browser, as an open terminal does. */
const GRACE_MS = 20_000
// When it was read is no news by itself.
const digestOf = (resource: RuntimeResource) =>
  hash('sha256', JSON.stringify({ ...resource, readAt: 0, readSequence: 0 }), 'base64')

interface Watched {
  connection: Connection
  runtime: RuntimeConnection
  key: string
  following: Following
  /** Revision when the native snapshot started, or none when no read is in flight. */
  readRevision?: number
  /** The digest of what was last pushed; none when the next reading is pushed whatever it is. */
  sent?: string
}

export class ConnectionWatchers implements Disposable {
  readonly changes = new Events<RuntimeResource>()
  private readonly watched = new Map<string, Watched>()
  private viewers = 0
  private running = false
  private closed = false
  private grace?: ReturnType<typeof setTimeout>
  private readonly options

  constructor(options: {
    store: Store
    follow(connection: RuntimeConnection, listener: FollowListener<RuntimeListing>): Following
    /** Adds what Canvas itself knows of the runtime's windows. */
    project(connection: RuntimeConnection, resource: RuntimeResource): RuntimeResource
    graceMs?: number
  }) {
    this.options = options
  }

  /** A browser listens until disposed. It is sent every connection as it is read now. */
  view(): Disposable {
    this.viewers++
    clearTimeout(this.grace)
    for (const entry of this.watched.values()) this.resend(entry)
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
      known?.following[Symbol.dispose]()
      this.watch(connection, runtime, key)
    }
  }
  private watch(connection: Connection, runtime: RuntimeConnection, key: string) {
    const entry = { connection, runtime, key } as Watched
    this.watched.set(runtime.id, entry)
    entry.following = this.options.follow(runtime, {
      reading: () => {
        if (this.watched.get(runtime.id) === entry) entry.readRevision = this.options.store.revision
      },
      snapshot: (listing, read) =>
        this.publish(
          entry,
          {
            status: 'online',
            readAt: read.at,
            readSequence: read.sequence,
            ...listing,
          },
          read,
        ),
      failed: (error) => {
        if (this.watched.get(runtime.id) !== entry) return
        // A failure replayed synchronously on joining predates this watch.
        if (entry.following && runtime.runtime === 'herdr')
          this.options.store.automation.loseRuntime(runtime.id)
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
  /**
   * A browser read this listing for itself. Read later than the last push, it is what that
   * browser shows; if it differs from the push, the next reading is sent even when it matches.
   */
  answered(resource: RuntimeResource) {
    const entry = this.watched.get(resource.id)
    if (entry && digestOf(resource) !== entry.sent) this.resend(entry)
  }
  private resend(entry: Watched) {
    entry.sent = undefined
    entry.following.refresh()
  }
  private publish(
    entry: Watched,
    listed: Omit<RuntimeResource, 'id' | 'name' | 'runtime'>,
    read?: { at: number; sequence: number },
  ) {
    if (this.watched.get(entry.runtime.id) !== entry) return
    const { runtime } = entry
    const resource = publicResources(this.options.store, {
      id: runtime.id,
      runtime: runtime.runtime,
      name: runtime.name,
      ...listed,
    })
    if (
      resource.status === 'online' &&
      !resource.error &&
      read &&
      entry.readRevision !== undefined
    ) {
      const present = new Map(
        resource.spaces.flatMap((space) =>
          space.windows.map((window) => [window.id, window.terminalId] as const),
        ),
      )
      const applied = this.options.store.reconcileWindowReferences(
        runtime,
        present,
        entry.readRevision,
      )
      entry.readRevision = undefined
      if (!applied) entry.following.refresh()
    }
    const projected = this.options.project(runtime, resource)
    const digest = digestOf(projected)
    if (digest === entry.sent) return
    entry.sent = digest
    this.changes.emit(projected)
  }
  private stop() {
    this.running = false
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
