export type Size = { cols: number; rows: number }
export type FocusGeometry = {
  type: 'focus-resize'
  token?: string
  active: boolean
  owned: boolean
  reason?: 'superseded' | 'ended'
}
interface Lease<Owner> {
  owner: Owner
  token: string
  baseline: Size
}

/**
 * Owns the Canvas client's viewport; herdr arbitrates native pane dimensions. A maximized view
 * leases it, and the size it had, or was given meanwhile, comes back when the lease ends.
 */
export class GeometryController<Owner extends object> {
  current: Size
  private lease?: Lease<Owner>
  private stopped = false

  private readonly apply
  private readonly notify
  private readonly failure

  constructor(
    initial: Size,
    apply: (size: Size) => void,
    notify: (reason?: FocusGeometry['reason']) => void,
    failure: () => void,
  ) {
    this.apply = apply
    this.notify = notify
    this.failure = failure
    this.current = initial
  }

  /** Every change goes through here, until the window closes. */
  private attempt(change: () => void) {
    if (this.stopped) return
    try {
      change()
    } catch {
      this.failure()
    }
  }
  private adopt(size: Size) {
    if (size.cols === this.current.cols && size.rows === this.current.rows) return
    this.apply(size)
    this.current = size
  }
  begin(owner: Owner, token: string, size: Size) {
    this.attempt(() => {
      const baseline = this.lease?.baseline ?? this.current
      this.adopt(size)
      this.lease = { owner, token, baseline }
      this.notify('superseded')
    })
  }
  update(owner: Owner, token: string, size: Size) {
    if (this.lease?.owner === owner && this.lease.token === token)
      this.attempt(() => this.adopt(size))
  }
  end(owner: Owner, token?: string) {
    if (this.lease?.owner === owner && (!token || this.lease.token === token))
      this.attempt(() => this.restore())
  }
  private restore() {
    const lease = this.lease
    if (!lease) return
    try {
      this.adopt(lease.baseline)
    } finally {
      this.lease = undefined
      this.notify('ended')
    }
  }
  /** The size of the window's cards, which waits while a maximized view is active. */
  persistent(size: Size) {
    this.attempt(() => {
      if (this.lease) this.lease.baseline = size
      else this.adopt(size)
    })
  }
  state(owner: Owner): FocusGeometry {
    return {
      type: 'focus-resize',
      active: !!this.lease,
      owned: this.lease?.owner === owner,
      ...(this.lease ? { token: this.lease.token } : {}),
    }
  }
  close() {
    if (this.stopped) return
    this.stopped = true
    try {
      this.restore()
    } catch {
      // A window that is gone has no size to give back.
    }
  }
}
