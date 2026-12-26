// Canvas's ids: a short prefix that names the kind, then twelve Crockford base32 digits — sixteen
// characters, one word, one double-click to copy. None is a secret: the connection that asks
// carries the authority. The digits only keep ids from repeating (a million of a kind collide with
// probability about 4×10⁻⁷), and a caller draws again on a collision.

export const idKinds = {
  session: 's',
  device: 'd',
  note: 'n',
  terminal: 't',
  asset: 'a',
  canvas: 'c',
  connection: 'r',
  runtime: 'u',
  accessToken: 'p',
} as const
export type IdKind = keyof typeof idKinds

export interface TerminalRef {
  terminalId: string
}

/** Twelve digits: sixty bits, and every id the same width. */
export const idDigits = 12
const alphabet = '0123456789abcdefghjkmnpqrstvwxyz'
/** The digits Crockford's alphabet allows, as a pattern. */
const digits = '[0-9a-hjkmnp-tv-z]'
/** The digit class, for a key of this encoding outside the `cv…` families. */
export const idDigitsPattern = digits

/** A kind's prefix, `cvs_` for a session and so on: what a person reads first. */
export const idPrefix = (kind: IdKind) => `cv${idKinds[kind]}_`

const patterns = new Map<IdKind, RegExp>()
/** The exact shape of a kind's id: its prefix, then twelve allowed digits. */
export function idPattern(kind: IdKind): RegExp {
  let pattern = patterns.get(kind)
  if (!pattern) {
    pattern = new RegExp(`^${idPrefix(kind)}${digits}{${idDigits}}$`)
    patterns.set(kind, pattern)
  }
  return pattern
}
export const isId = (kind: IdKind, value: string) => idPattern(kind).test(value)
/** A kind's id without anchors, for embedding inside a larger pattern. */
export const idSource = (kind: IdKind) => `${idPrefix(kind)}${digits}{${idDigits}}`

/** One Crockford digit for each random byte, shared by ids and the secrets people copy. */
export const randomDigits = (random: Uint8Array) =>
  Array.from(random, (byte) => alphabet[byte & 31]).join('')

/**
 * A new id of this kind, from twelve random bytes. Each byte's low five bits are one digit, so
 * every digit is equally likely (256 is a multiple of 32); a caller passes fresh bytes and draws
 * again on a collision.
 */
export const newId = (kind: IdKind, random: Uint8Array) =>
  idPrefix(kind) + randomDigits(random.subarray(0, idDigits))

/**
 * An id as a person or a program may write it: any case, I and L for 1, O for 0, as Crockford
 * reads them; undefined when it is no id of this kind.
 */
export function parseId(kind: IdKind, text: string): string | undefined {
  const value = text.trim().toLowerCase()
  const prefix = idPrefix(kind)
  if (!value.startsWith(prefix)) return
  const id = prefix + value.slice(prefix.length).replace(/[il]/g, '1').replace(/o/g, '0')
  return isId(kind, id) ? id : undefined
}
