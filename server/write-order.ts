import { divider } from '../shared/sections.ts'

/** Preserve concurrent appends. Overlapping rewrites get separate sections for review. */
export function reconcileText(
  kind: 'note' | 'composer',
  base: string,
  local: string,
  current: string,
) {
  if (current === base || current === local || !current) return local
  if (local === base || !local) return current
  const boundary = '\n' + divider + '\n'
  const separator = kind === 'composer' ? boundary : '\n'
  // A retry after an interrupted response must not append the same content twice.
  if (current.startsWith(local + separator)) return current
  if (!base) return local + separator + current
  if (current.startsWith(base)) {
    const tail = current.slice(base.length)
    if (tail.startsWith(separator)) return local + tail
    if (kind === 'note' && base.endsWith('\n'))
      return local + (local.endsWith('\n') ? '' : '\n') + tail
  }
  return local + boundary + current
}

/** The browser page that sent a write, and the write's position among that page's writes. */
export interface WriteMark {
  page: string
  sequence: number
}
const markPattern = /^([A-Za-z0-9_-]{1,64})\.([1-9]\d{0,14})$/

/** Read a `Canvas-Write` header: `<page>.<sequence>`. Every ordered write carries one. */
export function parseWriteMark(header: string | undefined): WriteMark {
  const match = markPattern.exec(header ?? '')
  if (!match) throw new Error('Invalid write order')
  return { page: match[1]!, sequence: Number(match[2]) }
}

/** A text as its page sent it, and the stored text it was made from. */
interface WrittenText {
  base: string
  content: string
}
interface Applied {
  sequences: Map<string, number>
  text?: WrittenText
}

/**
 * A page sends a keepalive copy of a save that may not survive its closing, so two of its writes
 * to one subject can arrive in either order. Each field keeps the newest write of each page;
 * writes of different pages are not ordered against each other.
 *
 * The record matters only while a page has not heard the answer to a write, so it lives in memory
 * and forgets the subjects written longest ago.
 */
export class WriteOrder {
  private readonly applied = new Map<string, Applied>()
  private readonly limit

  constructor(limit = 1024) {
    this.limit = limit
  }

  /** The fields of `subject` that no newer write of the same page has stored. */
  fresh<Field extends string>(mark: WriteMark, subject: string, fields: readonly Field[]): Field[] {
    const known = this.applied.get(key(mark, subject))
    return fields.filter((field) => (known?.sequences.get(field) ?? 0) < mark.sequence)
  }
  /**
   * The text to store for a page's write of `subject`, whose text is `current` now. A page that
   * names the base of its last write again has not heard that it was stored, so the new text
   * replaces that write instead of joining it.
   */
  merge(
    mark: WriteMark,
    subject: string,
    kind: 'note' | 'composer',
    { base, content }: WrittenText,
    current: string,
  ) {
    const last = this.applied.get(key(mark, subject))?.text
    const known = last?.base === base && current !== base ? last.content : base
    return reconcileText(kind, known, content, current)
  }
  /** The write stored these fields, and the text it brought if it had one. */
  record(mark: WriteMark, subject: string, fields: readonly string[], text?: WrittenText) {
    const id = key(mark, subject),
      known = this.applied.get(id) ?? { sequences: new Map<string, number>() }
    for (const field of fields)
      known.sequences.set(field, Math.max(known.sequences.get(field) ?? 0, mark.sequence))
    if (text) known.text = text
    this.applied.delete(id)
    this.applied.set(id, known)
    for (const oldest of this.applied.keys()) {
      if (this.applied.size <= this.limit) break
      this.applied.delete(oldest)
    }
  }
}
const key = (mark: WriteMark, subject: string) => `${mark.page} ${subject}`
