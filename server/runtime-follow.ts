// One watch of each runtime, shared by whoever follows it.
import { setTimeout as sleep } from 'node:timers/promises'
import { logIdentifier } from '../shared/log-line.ts'
import { log } from './log.ts'
import { onRelease } from './lifecycle.ts'
import type { RuntimeConnection } from './model.ts'
import { connectionKey } from './model.ts'
import type { ReadMark } from './sequence.ts'

interface Watch {
  refresh(): void
  close(): void
}
/** Opens a runtime's watch. It reports until closed, or until it ends. */
export type StartWatch<T> = (
  connection: RuntimeConnection,
  handlers: {
    snapshot(value: T, read: ReadMark): void
    ended(error: Error): void
  },
  signal: AbortSignal,
) => Promise<Watch>

export interface FollowListener<T> {
  snapshot(value: T, read: ReadMark): void
  /** Nothing is known of the connection until its next snapshot. */
  failed(error: Error): void
  /**
   * The watch was closed for good while this followed it, its connections released: nothing is
   * followed from now on, and whatever changed meanwhile goes unannounced.
   */
  closed?(): void
}
export interface Following extends Disposable {
  refresh(): void
  restart(): void
  /** The runtime watch ended when its connection was released. */
  readonly closed: boolean
}

/** How long a failed watch waits before trying again. */
const RETRY_MS = 500
const asError = (error: unknown) =>
  error instanceof Error ? error : new Error('Connection failed')

/**
 * Watches, and when the watch ends, tells the followers why at once and tries again after a fixed
 * short wait. `restart` drops whatever is open or waiting and opens a new watch at once.
 */
class Follower<T> {
  readonly listeners = new Set<FollowListener<T>>()
  private readonly stopping = new AbortController()
  private cancel?: () => void
  private nap?: AbortController
  private watch?: Watch
  private skipWait = false
  /** Why the last attempt failed, until one reads again. */
  private failure?: Error
  readonly connection

  constructor(connection: RuntimeConnection, start: StartWatch<T>) {
    this.connection = connection
    void this.run(start)
  }
  private get name() {
    return logIdentifier(this.connection.id)
  }
  private async run(start: StartWatch<T>) {
    const { signal } = this.stopping
    while (!signal.aborted) {
      await this.watchOnce(start)
      if (signal.aborted) break
      if (this.skipWait) {
        this.skipWait = false
        continue
      }
      const nap = new AbortController()
      this.nap = nap
      await sleep(RETRY_MS, undefined, {
        signal: AbortSignal.any([signal, nap.signal]),
        ref: false,
      }).catch(() => {})
      if (this.nap === nap) this.nap = undefined
      if (nap.signal.aborted && !signal.aborted) continue
    }
  }
  /** Resolves once a watch has opened and ended, or failed to open. */
  private watchOnce(start: StartWatch<T>) {
    const { signal } = this.stopping
    const ended = Promise.withResolvers<void>(),
      done = new AbortController()
    const end = (error?: Error) => {
      if (done.signal.aborted) return
      done.abort()
      if (this.cancel === cancel) this.cancel = undefined
      this.watch?.close()
      this.watch = undefined
      if (error && !signal.aborted) this.failed(error)
      ended.resolve()
    }
    const cancel = () => end()
    this.cancel = cancel
    signal.addEventListener('abort', () => end(), { signal: done.signal })
    const handlers = {
      snapshot: (value: T, read: ReadMark) => {
        if (!done.signal.aborted) this.read(value, read)
      },
      ended: end,
    }
    start(this.connection, handlers, AbortSignal.any([signal, done.signal])).then(
      (watch) => {
        if (done.signal.aborted) return watch.close()
        this.watch = watch
        log('connection', 'watch', { connection: this.name, state: 'open' })
      },
      (error) => end(asError(error)),
    )
    return ended.promise
  }
  private read(value: T, read: ReadMark) {
    this.failure = undefined
    log('connection', 'watch', { connection: this.name, state: 'read' })
    for (const listener of this.listeners) listener.snapshot(value, read)
  }
  private failed(error: Error) {
    this.failure = error
    log('connection', 'watch', { connection: this.name, state: 'error', retry: RETRY_MS })
    for (const listener of this.listeners) listener.failed(error)
  }
  add(listener: FollowListener<T>) {
    this.listeners.add(listener)
    // A newcomer reads for itself: nothing that was read is kept here.
    if (this.failure) listener.failed(this.failure)
    else this.watch?.refresh()
  }
  /** Read again if open; open again now if waiting to retry. */
  refresh() {
    if (this.watch) this.watch.refresh()
    else this.restart()
  }
  /** Drop what is open or in flight and try at once. */
  restart() {
    if (this.closed) return
    if (this.nap) {
      this.nap.abort()
      return
    }
    this.skipWait = true
    this.cancel?.()
  }
  get closed() {
    return this.stopping.signal.aborted
  }
  close() {
    if (this.closed) return
    const left = [...this.listeners]
    this.listeners.clear()
    this.stopping.abort()
    // A follower that disposed of its following has left already; those still on it are told.
    for (const listener of left) listener.closed?.()
    log('connection', 'watch', { connection: this.name, state: 'close' })
  }
}

/** The followers by connectionKey: a runtime reached another way is watched anew. */
const followers = new Map<string, Follower<unknown>>()
onRelease((connectionId) => {
  for (const [key, follower] of followers)
    if (connectionId === undefined || follower.connection.connectionId === connectionId) {
      followers.delete(key)
      follower.close()
    }
})

/** Follows a runtime until disposed. */
export function followRuntime<T>(
  connection: RuntimeConnection,
  start: StartWatch<T>,
  listener: FollowListener<T>,
): Following {
  const key = connectionKey(connection)
  const joined = followers.getOrInsertComputed(
    key,
    () => new Follower(connection, start) as Follower<unknown>,
  ) as Follower<T>
  joined.add(listener)
  return {
    refresh: () => joined.refresh(),
    restart: () => joined.restart(),
    get closed() {
      return joined.closed
    },
    [Symbol.dispose]() {
      if (!joined.listeners.delete(listener) || joined.listeners.size) return
      if (followers.get(key) === (joined as Follower<unknown>)) followers.delete(key)
      joined.close()
    },
  }
}

/** Reads a connection again after Canvas changed it, for whoever follows it. */
export function refreshRuntime(connection: RuntimeConnection) {
  followers.get(connectionKey(connection))?.refresh()
}

/** Opens a fresh watch now, for whoever follows the runtime. */
export function restartRuntime(connection: RuntimeConnection) {
  followers.get(connectionKey(connection))?.restart()
}

/** Opens fresh watches now for every runtime on a connection whose foreground registered. */
export function restartConnection(connectionId: string) {
  for (const follower of followers.values())
    if (follower.connection.connectionId === connectionId) follower.restart()
}
