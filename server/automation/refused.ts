/** Why automation refuses a request: the reason and details its CLI is told. */
export class Refused extends Error {
  readonly reason
  readonly extra

  constructor(reason: string, extra: Record<string, unknown> = {}) {
    super(reason)
    this.reason = reason
    this.extra = extra
  }
}

export const conflict = (detail?: string) => new Refused('automation-conflict', { detail })
export const invalid = () => new Refused('automation-invalid')
export const missing = () => new Refused('automation-target-not-found')
