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
  private recovery?: 'pending' | 'probing'
  private retryTimer?: ReturnType<typeof setTimeout>
  private handshakeTimer?: ReturnType<typeof setTimeout>
  private stableTimer?: ReturnType<typeof setTimeout>
  private readonly options

  constructor(options: ReconnectOptions) {
    this.options = options
  }

  private connect() {
    this.retryTimer = undefined
    if (!this.options.active() || this.stopped) return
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
    if (this.attempt)
      this.retryTimer = setTimeout(() => this.connect(), retryDelays[this.attempt - 1]!)
    else this.connect()
  }

  /** One probe after the runtime returns. Only a stable connection earns more retries. */
  recovered() {
    if (this.recovery) return
    if (this.stopped === 'exhausted') {
      this.stopped = undefined
      this.recovery = 'probing'
      this.connect()
    } else if (this.handshakeTimer !== undefined && this.attempt === retryDelays.length) {
      // The last probe may still be waiting on the old server. Do not race it.
      this.recovery = 'pending'
    }
  }

  restart() {
    this.pause()
    this.attempt = 0
    this.stopped = undefined
    this.connect()
  }

  connected() {
    this.recovery = undefined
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
    this.stopped = 'removed'
  }

  failed(retry = true) {
    const recovered = this.recovery === 'pending'
    this.pause()
    // A hidden or detached view cannot spend retries. Reserve its next attempt
    // for resume; a failure arriving in the background cannot exhaust it.
    if (retry && !this.options.active()) {
      this.attempt = Math.max(1, this.attempt)
      this.options.waiting(this.attempt)
      return
    }
    if (retry && recovered) {
      this.recovery = 'probing'
      return this.connect()
    }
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

  pause() {
    this.recovery = undefined
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    clearTimeout(this.handshakeTimer)
    this.handshakeTimer = undefined
    clearTimeout(this.stableTimer)
    this.stableTimer = undefined
  }
}
