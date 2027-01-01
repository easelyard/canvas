const retryDelays = [500, 1500, 3000] as const
const graceMs = 1000
const handshakeTimeout = 12_000
const stableConnection = 5000

/** A reconnect may reclaim only the input the user still has focused. */
export function terminalInputHasFocus(input?: HTMLElement): boolean {
  if (!input?.isConnected) return false
  const document = input.ownerDocument
  return !document.hidden && document.hasFocus() && document.activeElement === input
}

/**
 * Where a window's link is:
 * - `connected`: the server says the window is connected.
 * - `grace`: the link was lost; the last frame stays untouched for a moment.
 * - `reconnecting`: visible attempts, up to the retry budget.
 * - `disconnected`: the budget is spent; only a person or a fresh signal tries again.
 */
export type ReconnectPhase = 'connected' | 'grace' | 'reconnecting' | 'disconnected'

interface ReconnectOptions {
  active(): boolean
  connect(probe: boolean): void
  /** A visible attempt: 0 for the first connection, 1.. for retries after a loss. */
  waiting(attempt: number): void
  failed(): void
  timeout(): void
}

/**
 * The capped reconnect counter. Automatic retries run only after a grace period, and stop once
 * the budget is spent. A person clicking Reconnect starts a fresh visible budget; a fresh signal
 * (the workspace stream returning, the runtime listed again, the browser back online or the page
 * returning to the foreground) makes one silent attempt that never shows "reconnecting".
 */
export class TerminalReconnect {
  private phase: ReconnectPhase = 'disconnected'
  /** Retries spent: 0 on the first connection, 1..retryDelays.length afterwards. */
  private attempt = 0
  /** The current attempt is silent: the card keeps showing its disconnected state. */
  private silent = false
  /** A signal arrived while no view was shown; it probes once a view returns. */
  private pending = false
  private started = false
  private stopped?: 'removed' | 'refused'
  private graceTimer?: ReturnType<typeof setTimeout>
  private retryTimer?: ReturnType<typeof setTimeout>
  private handshakeTimer?: ReturnType<typeof setTimeout>
  private stableTimer?: ReturnType<typeof setTimeout>
  private readonly options

  constructor(options: ReconnectOptions) {
    this.options = options
  }

  get current(): ReconnectPhase {
    return this.phase
  }
  /** A silent attempt is under way: nothing may show until it succeeds. */
  get quiet(): boolean {
    return this.silent && this.handshakeTimer !== undefined
  }

  private clearTimers() {
    clearTimeout(this.graceTimer)
    this.graceTimer = undefined
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    clearTimeout(this.handshakeTimer)
    this.handshakeTimer = undefined
    clearTimeout(this.stableTimer)
    this.stableTimer = undefined
  }

  /** One connection attempt, visible or silent. */
  private connect(visible: number | undefined, announce = true) {
    this.clearTimers()
    this.pending = false
    if (!this.options.active() || this.stopped) return
    if (visible !== undefined && announce) this.options.waiting(visible)
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = undefined
      if (this.options.active()) this.options.timeout()
    }, handshakeTimeout)
    const probe = this.started
    this.started = true
    this.options.connect(probe)
  }

  /** The first mount of a session, or a later one with no connection. */
  resume(windowPresent = false) {
    if (this.stopped === 'removed' && windowPresent) {
      this.stopped = undefined
      this.started = false
      this.attempt = 0
      this.phase = 'disconnected'
    }
    if (!this.options.active() || this.stopped) return
    if (!this.started) {
      this.phase = 'reconnecting'
      this.attempt = 0
      this.silent = false
      this.connect(0)
      return
    }
    if (this.handshakeTimer !== undefined) return
    if (this.phase === 'connected') {
      // No connection reaches a view that returns: the link ended while it was away.
      this.phase = 'grace'
      this.silent = false
      return this.armGrace()
    }
    if (this.phase === 'grace') return this.armGrace()
    if (this.phase === 'reconnecting') {
      if (this.retryTimer !== undefined) return
      return this.connect(this.attempt, false)
    }
    if (this.pending) {
      this.pending = false
      this.probe()
    }
  }

  /** The page came back to the foreground: reset the budget, then retry. */
  foreground() {
    if (!this.options.active() || this.stopped) return
    if (!this.started) return this.resume()
    if (this.phase === 'connected') return
    if (this.phase === 'grace') {
      this.attempt = 0
      this.armGrace()
      return
    }
    if (this.phase === 'reconnecting') {
      this.attempt = 1
      this.silent = false
      this.connect(1)
      return
    }
    if (this.handshakeTimer !== undefined) return
    this.probe()
  }

  /** A non-manual signal from outside this view: one silent attempt when disconnected. */
  signal() {
    if (this.stopped || this.phase !== 'disconnected') return
    if (!this.options.active()) {
      this.pending = true
      return
    }
    if (this.handshakeTimer !== undefined) return
    this.probe()
  }

  /** The Reconnect button: a fresh visible budget from the first attempt. */
  manual() {
    if (!this.options.active()) return
    this.pending = false
    this.stopped = undefined
    this.attempt = 1
    this.silent = false
    this.phase = 'reconnecting'
    this.connect(1)
  }

  /** The runtime itself is known to be offline: show disconnected with no retries. */
  offline() {
    this.clearTimers()
    this.pending = false
    this.silent = false
    this.stopped = undefined
    this.attempt = 0
    this.phase = 'disconnected'
  }

  private probe() {
    this.silent = true
    this.attempt = 0
    this.connect(undefined)
  }

  private armGrace() {
    this.clearTimers()
    if (!this.options.active()) return
    this.graceTimer = setTimeout(() => {
      this.graceTimer = undefined
      if (!this.options.active() || this.stopped || this.phase !== 'grace') return
      if (this.attempt >= retryDelays.length) return this.exhaust()
      this.attempt = this.attempt ? this.attempt + 1 : 1
      this.phase = 'reconnecting'
      this.silent = false
      this.connect(this.attempt)
    }, graceMs)
  }

  private exhaust() {
    this.clearTimers()
    this.silent = false
    this.phase = 'disconnected'
    this.options.failed()
  }

  /** A visible connection attempt was established. */
  connected() {
    clearTimeout(this.graceTimer)
    this.graceTimer = undefined
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    clearTimeout(this.handshakeTimer)
    this.handshakeTimer = undefined
    this.silent = false
    this.phase = 'connected'
    if (this.stableTimer !== undefined || !this.options.active()) return
    this.stableTimer = setTimeout(() => {
      this.stableTimer = undefined
      if (this.options.active() && this.phase === 'connected') this.attempt = 0
    }, stableConnection)
  }

  /** The link was lost while the view is shown. */
  lost(retry = true) {
    if (this.stopped) return
    if (!this.options.active()) return
    if (this.phase === 'connected') {
      this.phase = 'grace'
      this.silent = false
      this.armGrace()
      return
    }
    if (this.phase === 'grace') return this.armGrace()
    if (this.phase === 'disconnected') {
      // A silent attempt failed and ended before it connected: the card stays as it was,
      // now saying why the last try failed. No budget is spent.
      const probing = this.handshakeTimer !== undefined
      this.clearTimers()
      this.silent = false
      if (!probing) return
      if (!retry) this.stopped = 'refused'
      this.options.failed()
      return
    }
    if (!retry) {
      this.clearTimers()
      this.stopped = 'refused'
      this.phase = 'disconnected'
      this.options.failed()
      return
    }
    if (this.attempt >= retryDelays.length) return this.exhaust()
    this.attempt++
    this.options.waiting(this.attempt)
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = undefined
        this.connect(this.attempt, false)
      },
      retryDelays[this.attempt - 1]!,
    )
  }

  /** A confirmed window removal retires this view without showing an outage. */
  stop() {
    this.pause()
    this.pending = false
    this.silent = false
    this.stopped = 'removed'
  }

  /** Keeps the phase and stops all timers while the view is hidden or detached. */
  pause() {
    this.clearTimers()
    this.silent = false
  }
}
