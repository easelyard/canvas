import type { LiveTerminal } from './live-terminal.ts'
import type { Store } from './state.ts'
import type { TerminalManager } from './terminals.ts'

/**
 * Holds one window open for something that outlives its terminal, such as a recording: a terminal
 * that closes is opened again, waiting longer after each failure, until the window is removed. A
 * terminal that a browser opens meanwhile is taken up at once.
 */
export class WindowFollower implements Disposable {
  /** The window's terminal, unless the window is away. */
  terminal?: LiveTerminal
  private attached?: Disposable
  private timer?: ReturnType<typeof setTimeout>
  private attempt = 0
  private disposed = false
  private readonly openings
  private readonly options

  constructor(options: {
    terminalId: string
    store: Store
    terminals: Pick<TerminalManager, 'open' | 'opened'>
    /** The waits before opening the window again; the last one repeats. */
    delays: readonly number[]
    /** Follows a terminal until what this returns is disposed, which also happens as it closes. */
    attach(terminal: LiveTerminal): Disposable
    /** The window was removed: there is nothing left to follow. */
    removed(): void
  }) {
    this.options = options
    this.openings = options.terminals.opened.subscribe((terminal) => {
      if (terminal.terminalId === options.terminalId) this.take(terminal)
    })
  }

  take(terminal: LiveTerminal) {
    if (this.disposed || terminal.closed || terminal === this.terminal) return
    this.leave()
    clearTimeout(this.timer)
    this.attempt = 0
    const attached = new DisposableStack()
    attached.use(terminal.hold((removed) => this.closed(removed)))
    attached.use(this.options.attach(terminal))
    this.terminal = terminal
    this.attached = attached
  }
  /** Opens the window now, and again later while that fails. */
  async open() {
    const { terminalId, store, terminals } = this.options
    try {
      this.take(await terminals.open(terminalId))
    } catch {
      if (this.disposed || this.terminal) return
      if (store.directory.find(terminalId)) this.reopen()
      else this.options.removed()
    }
  }
  private closed(removed: boolean) {
    this.leave()
    if (removed) this.options.removed()
    else this.reopen()
  }
  private reopen() {
    const { delays } = this.options
    clearTimeout(this.timer)
    this.timer = setTimeout(
      () => void this.open(),
      delays[Math.min(this.attempt++, delays.length - 1)],
    )
    this.timer.unref()
  }
  private leave() {
    this.attached?.[Symbol.dispose]()
    this.attached = undefined
    this.terminal = undefined
  }

  [Symbol.dispose]() {
    this.disposed = true
    clearTimeout(this.timer)
    this.openings[Symbol.dispose]()
    this.leave()
  }
}
