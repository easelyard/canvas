import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto'
import { CanvasError } from '../cli/errors.ts'
import { transports, type Transport } from './model.ts'
export function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex')
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`
}
export function verifyPassword(password: string, hash: string) {
  const [salt, key] = hash.split(':')
  if (!salt || !key || key.length !== 128) return false
  const actual = scryptSync(password, salt, 64)
  const expected = Buffer.from(key, 'hex')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}
/** Ten wrong passwords within a minute of the first stop every check of one until it ends. */
export class PasswordAttempts {
  private wrong = 0
  private until = 0

  get blocked() {
    return this.wrong >= 10 && this.until > Date.now()
  }
  failed() {
    const now = Date.now()
    if (this.until <= now) {
      this.wrong = 0
      this.until = now + 60_000
    }
    this.wrong++
  }
  succeeded() {
    this.until = 0
  }
}

export function bearerToken(header: string | undefined): string {
  return /^Bearer ([A-Za-z0-9_-]{1,256})$/u.exec(header || '')?.[1] || ''
}

export function parseAllowedOrigins(value = ''): Set<string> {
  return new Set(
    value
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => {
        let url: URL
        try {
          url = new URL(value)
        } catch {
          throw new CanvasError('CANVAS_ALLOWED_ORIGINS must contain exact HTTP(S) origins')
        }
        if (
          !['http:', 'https:'].includes(url.protocol) ||
          url.origin !== value ||
          url.username ||
          url.password
        )
          throw new CanvasError('CANVAS_ALLOWED_ORIGINS must contain exact HTTP(S) origins')
        return url.origin
      }),
  )
}

/** `CANVAS_ALLOWED_TRANSPORTS`: a comma-separated subset of the transports, or all when unset. */
export function parseAllowedTransports(value?: string): Transport[] {
  if (value === undefined) return [...transports]
  const names = new Set(value.split(',').map((name) => name.trim()))
  const allowed = transports.filter((name) => names.has(name))
  if (allowed.length !== names.size)
    throw new CanvasError('Invalid CANVAS_ALLOWED_TRANSPORTS. Use local, ssh or connect.')
  return allowed
}

export function allowedOrigin(
  origin: string,
  requestOrigin: string,
  allowed: ReadonlySet<string>,
): boolean {
  try {
    const url = new URL(origin)
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      url.origin === origin &&
      (origin === requestOrigin || allowed.has(origin))
    )
  } catch {
    return false
  }
}
