const retryDelays = [500, 1500, 3000] as const
const handshakeTimeout = 12_000
const stableConnection = 5000

/** A reconnect may reclaim only the input the user still has focused. */
export function terminalInputHasFocus(input?: HTMLElement): boolean {
  if (!input?.isConnected) return false
  const document = input.ownerDocument
  return !document.hidden && document.hasFocus() && document.activeElement === input
}

interface ReconnectOptions {
  active(): boolean
  connect(probe: boolean): void
  waiting(attempt: number): void
  failed(): void
  timeout(): void
}

/** One bounded retry budget survives view remounts and brief socket flaps. */
export class TerminalReconnect {
  private attempt = 0
  private started = false
  private stopped?: 'exhausted' | 'removed' | 'refused'
  /** The runtime came back: the exhausted budget gives one more probe. */
  private recovery = false
  /** A confirmed offline runtime paused this link until its recovery is reported. */
  private awaitingRecovery = false
  private retryTimer?: ReturnType<typeof setTimeout>
  private handshakeTimer?: ReturnType<typeof setTimeout>
  private stableTimer?: ReturnType<typeof setTimeout>
  private readonly options

  constructor(options: ReconnectOptions) {
    this.options = options
  }

  private connect() {
    this.retryTimer = undefined
    this.awaitingRecovery = false
    if (!this.options.active() || this.stopped) return
    this.recovery = false
    this.options.waiting(this.attempt)
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = undefined
      if (this.options.active()) this.options.timeout()
    }, handshakeTimeout)
    const probe = this.started
    this.started = true
    this.options.connect(probe)
  }

  resume(windowPresent = false) {
    if (windowPresent && this.stopped === 'removed') {
      this.attempt = 0
      this.stopped = undefined
    }
    if (
      !this.options.active() ||
      this.stopped ||
      this.retryTimer !== undefined ||
      this.handshakeTimer !== undefined
    )
      return
    if (this.attempt && !this.recovery)
      this.retryTimer = setTimeout(() => this.connect(), retryDelays[this.attempt - 1]!)
    else this.connect()
  }

  /** One probe after the runtime returns. Only a stable connection earns more retries. */
  recovered() {
    if (this.stopped === 'exhausted') {
      this.stopped = undefined
      this.recovery = true
      this.resume()
      // The last probe may still be waiting on the old server. Do not race it.
    } else if (this.handshakeTimer !== undefined && this.attempt === retryDelays.length)
      this.recovery = true
    else if (this.awaitingRecovery) {
      this.awaitingRecovery = false
      this.resume()
    }
  }

  restart() {
    this.pause()
    this.attempt = 0
    this.stopped = undefined
    this.connect()
  }

  connected() {
    this.recovery = false
    clearTimeout(this.handshakeTimer)
    this.handshakeTimer = undefined
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    if (this.stableTimer !== undefined || !this.options.active()) return
    this.stableTimer = setTimeout(() => {
      this.stableTimer = undefined
      if (this.options.active()) this.attempt = 0
    }, stableConnection)
  }

  /** A confirmed window removal retires this view without showing an outage. */
  stop() {
    this.pause()
    this.awaitingRecovery = false
    this.stopped = 'removed'
  }

  failed(retry = true) {
    const recovered = this.recovery
    this.pause()
    // A hidden or detached view cannot spend retries. Reserve its next attempt
    // for resume; a failure arriving in the background cannot exhaust it.
    if (retry && !this.options.active()) {
      this.attempt = Math.max(1, this.attempt)
      this.options.waiting(this.attempt)
      return
    }
    if (retry && recovered) return this.connect()
    if (!retry || this.attempt === retryDelays.length) {
      this.stopped = retry ? 'exhausted' : 'refused'
      this.options.failed()
      return
    }
    this.attempt++
    this.options.waiting(this.attempt)
    if (this.options.active())
      this.retryTimer = setTimeout(() => this.connect(), retryDelays[this.attempt - 1]!)
  }

  /** Resets a non-refused retry budget when the runtime itself is confirmed offline. */
  resetBudget() {
    this.pause()
    this.attempt = 0
    if (this.stopped === 'exhausted') this.stopped = undefined
    this.awaitingRecovery = !this.stopped
  }

  pause() {
    this.recovery = false
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    clearTimeout(this.handshakeTimer)
    this.handshakeTimer = undefined
    clearTimeout(this.stableTimer)
    this.stableTimer = undefined
  }
}
