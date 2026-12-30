// One watch of each runtime, shared by whoever follows it.
import { setTimeout as sleep } from 'node:timers/promises'
import { logIdentifier } from '../shared/log-line.ts'
import { ConnectionOffline } from './connect.ts'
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
  wake(): void
  /** The runtime watch ended when its connection was released. */
  readonly closed: boolean
}

const FIRST_RETRY_MS = 250
const LAST_RETRY_MS = 5000
const asError = (error: unknown) =>
  error instanceof Error ? error : new Error('Connection failed')

/**
 * Watches, and when the watch ends, tells the followers why at once, waits and watches again:
 * soon after a watch that read something, then each time twice as long. A refresh meanwhile
 * waits too, since every attempt may cost an SSH login.
 */
class Follower<T> {
  readonly listeners = new Set<FollowListener<T>>()
  private readonly stopping = new AbortController()
  private retry?: AbortController
  private cancelWatch?: (error: Error) => void
  private woke = false
  private delay = FIRST_RETRY_MS
  /** The open watch. */
  private watch?: Watch
  /** Why there is no watch, until one reads again. */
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
      if (this.woke) {
        this.woke = false
        this.delay = FIRST_RETRY_MS
        continue
      }
      const retry = new AbortController()
      this.retry = retry
      await sleep(this.delay, undefined, {
        signal: AbortSignal.any([signal, retry.signal]),
        ref: false,
      }).catch(() => {})
      if (this.retry === retry) this.retry = undefined
      if (this.woke) {
        this.woke = false
        this.delay = FIRST_RETRY_MS
      } else {
        this.delay = Math.min(this.delay * 2, LAST_RETRY_MS)
      }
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
      if (this.cancelWatch === cancel) this.cancelWatch = undefined
      this.watch?.close()
      this.watch = undefined
      if (error && !signal.aborted) this.failed(error)
      ended.resolve()
    }
    const cancel = (error: Error) => end(error)
    this.cancelWatch = cancel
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
        this.woke = false
        this.watch = watch
        log('connection', 'watch', { connection: this.name, state: 'open' })
      },
      (error) => end(asError(error)),
    )
    return ended.promise
  }
  private read(value: T, read: ReadMark) {
    this.failure = undefined
    this.delay = FIRST_RETRY_MS
    log('connection', 'watch', { connection: this.name, state: 'read' })
    for (const listener of this.listeners) listener.snapshot(value, read)
  }
  private failed(error: Error) {
    this.failure = error
    log('connection', 'watch', { connection: this.name, state: 'error', retry: this.delay })
    for (const listener of this.listeners) listener.failed(error)
  }
  add(listener: FollowListener<T>) {
    this.listeners.add(listener)
    // A newcomer reads for itself: nothing that was read is kept here.
    if (this.failure) listener.failed(this.failure)
    else this.watch?.refresh()
  }
  refresh() {
    this.watch?.refresh()
  }
  wake() {
    if (this.closed) return
    if (this.watch) {
      this.watch.refresh()
      return
    }
    this.woke = true
    this.delay = FIRST_RETRY_MS
    this.retry?.abort()
  }
  disconnect() {
    if (this.closed) return
    if (this.cancelWatch) this.cancelWatch(new ConnectionOffline())
    else if (!(this.failure instanceof ConnectionOffline)) this.failed(new ConnectionOffline())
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
    wake: () => joined.wake(),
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

/** Wakes a runtime's watch immediately after the runtime was explicitly started. */
export function wakeRuntime(connection: RuntimeConnection) {
  followers.get(connectionKey(connection))?.wake()
}

/** Wakes every watched runtime on a connection that just came back online. */
export function wakeConnection(connectionId: string) {
  for (const follower of followers.values())
    if (follower.connection.connectionId === connectionId) follower.wake()
}

/** Marks every watched runtime on a dropped connection disconnected immediately. */
export function disconnectConnection(connectionId: string) {
  for (const follower of followers.values())
    if (follower.connection.connectionId === connectionId) follower.disconnect()
}
