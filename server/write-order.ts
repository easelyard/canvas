import { RequestError } from './errors.ts'
import { diff } from 'node:util'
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
  // The stored text may already hold what this page wrote and more.
  if (local.startsWith(current) && current.startsWith(base)) return local
  if (current.startsWith(local) && local.startsWith(base)) return current
  return mergeChanges(base, local, current) ?? local + boundary + current
}

/** A changed run of lines: `base[from..to)` becomes `lines`. */
interface Hunk {
  from: number
  to: number
  lines: string[]
}
/** Beyond this, a rewrite is shown as separate sections rather than diffed. */
const MAX_CHANGED_LINES = 2000

/** Lines without their newline. A trailing newline leaves an empty paragraph to type into. */
function lines(text: string) {
  const split = text.split('\n')
  if (split.length > 1 && split.at(-1) === '') split.pop()
  return split
}

/** The lines `text` changed from `base`, or nothing when too many changed. */
function changes(base: string[], text: string[]): Hunk[] | undefined {
  let start = 0
  while (start < base.length && start < text.length && base[start] === text[start]) start++
  let baseEnd = base.length,
    textEnd = text.length
  while (baseEnd > start && textEnd > start && base[baseEnd - 1] === text[textEnd - 1]) {
    baseEnd--
    textEnd--
  }
  if (baseEnd - start > MAX_CHANGED_LINES || textEnd - start > MAX_CHANGED_LINES) return undefined
  const hunks: Hunk[] = []
  let at = start,
    hunk: Hunk | undefined
  for (const [op, line] of diff(base.slice(start, baseEnd), text.slice(start, textEnd))) {
    if (op === 0) {
      if (hunk) hunks.push(hunk)
      hunk = undefined
      at++
      continue
    }
    hunk ??= { from: at, to: at, lines: [] }
    // util.diff marks a line of the first text 1, a line of the second -1.
    if (op === 1) {
      hunk.to++
      at++
    } else hunk.lines.push(line)
  }
  if (hunk) hunks.push(hunk)
  return hunks
}

const isInsertion = (hunk: Hunk) => hunk.from === hunk.to

/** The lines both arrays start with. */
function commonPrefix(one: string[], other: string[]) {
  let length = 0
  while (length < one.length && length < other.length && one[length] === other[length]) length++
  return length
}

function appendHunk(merged: Hunk[], hunk: Hunk) {
  merged.push({ ...hunk, lines: [...hunk.lines] })
}
function sameHunk(last: Hunk, hunk: Hunk) {
  return (
    last.from === hunk.from &&
    last.to === hunk.to &&
    last.lines.join('\n') === hunk.lines.join('\n')
  )
}
/** Apply one hunk; false when it overlaps what is already merged. */
function mergeHunk(merged: Hunk[], hunk: Hunk): boolean {
  const last = merged.at(-1)
  if (!last) {
    appendHunk(merged, hunk)
    return true
  }
  if (sameHunk(last, hunk)) return true
  if (hunk.from < last.to) return false
  if (isInsertion(last) && isInsertion(hunk) && hunk.from === last.from) {
    const shared = commonPrefix(last.lines, hunk.lines)
    // The same lines added at one point are kept once; different lines after them overlap.
    if (shared && shared < last.lines.length && shared < hunk.lines.length) return false
    last.lines.push(...hunk.lines.slice(shared))
    return true
  }
  if (isInsertion(last) && hunk.from === last.from) {
    const shared = commonPrefix(last.lines, hunk.lines)
    if (shared) {
      last.lines.push(...hunk.lines.slice(shared))
      last.to = hunk.to
    } else appendHunk(merged, hunk)
    return true
  }
  appendHunk(merged, hunk)
  return true
}

/**
 * Apply the lines each side changed when those lines do not overlap. Lines both sides added at
 * one point follow each other; an insertion that repeats the start of the other side's change is
 * kept once; anything overlapping yields nothing, for separate sections.
 */
function mergeChanges(base: string, local: string, current: string) {
  const baseLines = lines(base)
  const mine = changes(baseLines, lines(local)),
    theirs = changes(baseLines, lines(current))
  if (!mine || !theirs) return
  const ordered = [
    ...mine.map((hunk) => ({ hunk, side: 0 })),
    ...theirs.map((hunk) => ({ hunk, side: 1 })),
  ].sort((a, b) => a.hunk.from - b.hunk.from || a.hunk.to - b.hunk.to || a.side - b.side)
  const merged: Hunk[] = []
  for (const { hunk } of ordered) if (!mergeHunk(merged, hunk)) return
  const result: string[] = []
  let at = 0
  for (const { from, to, lines: added } of merged) {
    result.push(...baseLines.slice(at, from), ...added)
    at = to
  }
  result.push(...baseLines.slice(at))
  const text = result.join('\n')
  // Both sides kept the empty paragraph a trailing newline leaves.
  return local.endsWith('\n') && current.endsWith('\n') ? text + '\n' : text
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
  if (!match) throw new RequestError(409, 'Invalid write order')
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
