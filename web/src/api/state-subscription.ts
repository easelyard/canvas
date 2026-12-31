import type { DeviceEvent } from '../../../shared/presence.ts'
import { readStateEvents } from './state-stream.ts'

/** The server sends a keepalive every 15 s: two missed and the stream is taken for stuck. */
const STATE_STREAM_SILENCE_MS = 35_000
const STATE_STREAM_RETRY_MS = 2000
const STATE_STREAM_MAX_RETRY_MS = 30_000

export interface StateEventHandlers {
  /** A stream began; everything is about to be sent again. */
  connected(): void | Promise<void>
  /** The stream ended: what was received may no longer hold. */
  disconnected(): void
  /** The stream failed to open or ended unexpectedly. */
  failed?(error: unknown): void
  state(value: unknown): void
  topology(value: unknown): void
  devices(value: DeviceEvent): void
  account(username: string): void
  notification(value: unknown): void
}

export interface StateSubscription {
  /**
   * Ensure the stream is live. Reconnects immediately and returns `false` when disconnected,
   * backing off, or silent longer than `staleMs`; returns `true` when already live and fresh.
   */
  ensureLive(staleMs?: number): boolean
  close(): void
}

export interface StateSubscriptionTransport {
  open(signal: AbortSignal): Promise<Response>
  isCurrent(): boolean
  onUnauthorized(): void
  silenceMs?: number
  retryMs?: number
  maxRetryMs?: number
  now?: () => number
  random?: () => number
}

function dispatchStateEvent(
  event: string,
  data: string,
  receive: StateEventHandlers,
  onUnauthorized: () => void,
): 'unauthorized' | 'delivered' | 'ignored' {
  if (event === 'unauthorized') {
    onUnauthorized()
    return 'unauthorized'
  }
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return 'ignored' // A whole value follows; live events are not replayed.
  }
  if (event === 'state') receive.state(value)
  else if (event === 'topology') receive.topology(value)
  else if (event === 'devices') receive.devices(value as DeviceEvent)
  else if (event === 'notification') receive.notification(value)
  else if (event === 'account' && typeof (value as { username?: unknown })?.username === 'string')
    receive.account((value as { username: string }).username)
  else return 'ignored'
  return 'delivered'
}

/** The server publishes complete snapshots; reconnecting never needs event replay. */
export function createStateSubscription(
  receive: StateEventHandlers,
  transport: StateSubscriptionTransport,
): StateSubscription {
  const silenceMs = transport.silenceMs ?? STATE_STREAM_SILENCE_MS
  const retryMs = transport.retryMs ?? STATE_STREAM_RETRY_MS
  const maxRetryMs = transport.maxRetryMs ?? STATE_STREAM_MAX_RETRY_MS
  const now = transport.now ?? Date.now
  const random = transport.random ?? Math.random
  let closed = false
  let unauthorized = false
  let phase: 'connecting' | 'live' | 'waiting' | 'closed' = 'waiting'
  let attempt = 0
  let failures = 0
  let lastEventAt = 0
  let active: AbortController | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  const nextRetryDelay = () => {
    const ceiling = Math.min(maxRetryMs, retryMs * 2 ** Math.min(failures, 30))
    failures++
    const factor = 0.5 + Math.min(1, Math.max(0, random())) * 0.5
    return Math.round(ceiling * factor)
  }

  const activeAttempt = (generation: number) =>
    attempt === generation && !closed && !unauthorized && transport.isCurrent()

  const connect = async () => {
    if (closed || unauthorized || !transport.isCurrent()) return
    clearTimeout(retryTimer)
    retryTimer = undefined
    const generation = ++attempt
    const controller = new AbortController()
    active = controller
    phase = 'connecting'
    let silence: ReturnType<typeof setTimeout> | undefined
    let failure: unknown
    const markAlive = () => {
      lastEventAt = now()
      clearTimeout(silence)
      silence = setTimeout(() => controller.abort(new Error('State stream timed out')), silenceMs)
    }
    markAlive()
    try {
      const response = await transport.open(controller.signal)
      if (!activeAttempt(generation)) {
        void response.body?.cancel().catch(() => {})
        return
      }
      if (response.status === 401) {
        void response.body?.cancel().catch(() => {})
        unauthorized = true
        phase = 'closed'
        transport.onUnauthorized()
        return
      }
      if (!response.ok || !response.body) throw new Error('State stream unavailable')
      phase = 'live'
      failures = 0
      markAlive()
      try {
        await receive.connected()
        if (!activeAttempt(generation) || controller.signal.aborted) {
          void response.body.cancel().catch(() => {})
          return
        }
        await readStateEvents(
          response.body,
          (event, data) => {
            if (!activeAttempt(generation)) return
            markAlive()
            if (
              dispatchStateEvent(event, data, receive, () => {
                unauthorized = true
                phase = 'closed'
                transport.onUnauthorized()
              }) === 'unauthorized'
            )
              controller.abort()
          },
          () => {
            if (activeAttempt(generation)) markAlive()
          },
        )
      } catch (error) {
        void response.body.cancel().catch(() => {})
        throw error
      }
    } catch (error) {
      failure = error
    } finally {
      clearTimeout(silence)
      if (active === controller) active = undefined
    }
    if (!activeAttempt(generation)) return
    phase = 'waiting'
    receive.disconnected()
    receive.failed?.(failure ?? new Error('State stream closed'))
    retryTimer = setTimeout(() => void connect(), nextRetryDelay())
  }

  void connect()

  return {
    ensureLive(staleMs?: number) {
      if (closed || unauthorized || !transport.isCurrent()) return false
      const stale = staleMs !== undefined && now() - lastEventAt > staleMs
      if (phase === 'live') {
        if (!stale) return true
        active?.abort()
        active = undefined
        receive.disconnected()
        void connect()
        return false
      }
      if (phase === 'connecting') {
        if (!stale) return false
        active?.abort()
        active = undefined
        void connect()
        return false
      }
      clearTimeout(retryTimer)
      retryTimer = undefined
      failures = 0
      void connect()
      return false
    },
    close() {
      closed = true
      attempt++
      phase = 'closed'
      clearTimeout(retryTimer)
      retryTimer = undefined
      active?.abort()
      active = undefined
    },
  }
}
