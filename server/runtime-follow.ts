// One watch of each connection, shared by whoever follows it.
import { setTimeout as sleep } from 'node:timers/promises'
import { logIdentifier } from '../shared/log-line.ts'
import { log } from './log.ts'
import { onRelease } from './lifecycle.ts'
import type { RuntimeConnection } from './state.ts'
import { connectionKey } from './state.ts'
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
    reading?(read: ReadMark): void
    ended(error: Error): void
  },
  signal: AbortSignal,
) => Promise<Watch>

export interface FollowListener<T> {
  snapshot(value: T, read: ReadMark): void
  /** A native read began; its result can only describe shared state from this point. */
  reading?(read: ReadMark): void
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
  /** The connection's connections were released, which ends its watch for good. */
  readonly closed: boolean
}

const FIRST_RETRY_MS = 250
const LAST_RETRY_MS = 5000
/** What a follower watches: a runtime's identity, including the endpoint it was pointed at. */
const runtimeKey = (connection: RuntimeConnection) => connectionKey(connection)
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
  private delay = FIRST_RETRY_MS
  /** The open watch. */
  private watch?: Watch
  /** Why there is no watch, until one reads again. */
  private failure?: Error
  constructor(
    readonly connection: RuntimeConnection,
    start: StartWatch<T>,
  ) {
    void this.run(start)
  }
  private get name() {
    return logIdentifier(this.connection.id)
  }
  private async run(start: StartWatch<T>) {
    const { signal } = this.stopping
    while (!signal.aborted) {
      await this.watchOnce(start)
      await sleep(this.delay, undefined, { signal, ref: false }).catch(() => {})
      this.delay = Math.min(this.delay * 2, LAST_RETRY_MS)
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
      this.watch?.close()
      this.watch = undefined
      if (error && !signal.aborted) this.failed(error)
      ended.resolve()
    }
    signal.addEventListener('abort', () => end(), { signal: done.signal })
    const handlers = {
      reading: (read: ReadMark) => {
        if (!done.signal.aborted) this.reading(read)
      },
      snapshot: (value: T, read: ReadMark) => {
        if (!done.signal.aborted) this.read(value, read)
      },
      ended: end,
    }
    start(this.connection, handlers, signal).then(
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
    this.delay = FIRST_RETRY_MS
    log('connection', 'watch', { connection: this.name, state: 'read' })
    for (const listener of this.listeners) listener.snapshot(value, read)
  }
  private reading(read: ReadMark) {
    for (const listener of this.listeners) listener.reading?.(read)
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

const followers = new Map<string, Follower<unknown>>()
onRelease((connectionId) => {
  for (const [key, follower] of followers)
    if (connectionId === undefined || follower.connection.connectionId === connectionId) {
      followers.delete(key)
      follower.close()
    }
})

/** Follows a connection until disposed. `start` is the connection's runtime's. */
export function followRuntime<T>(
  connection: RuntimeConnection,
  start: StartWatch<T>,
  listener: FollowListener<T>,
): Following {
  const key = runtimeKey(connection)
  let follower = followers.get(key) as Follower<T> | undefined
  if (!follower) {
    follower = new Follower(connection, start)
    followers.set(key, follower as Follower<unknown>)
  }
  const joined = follower
  joined.add(listener)
  return {
    refresh: () => joined.refresh(),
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
  followers.get(runtimeKey(connection))?.refresh()
}
