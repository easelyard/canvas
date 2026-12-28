// What a text on the screen can open: web addresses, and files on the terminal's own connection.
import {
  fileUrlPath,
  isAbsolutePath,
  isConnectionPath,
  normalizePath,
  resolvePath,
} from '../../../../../shared/machine-path.ts'
import { MAX_CHECKED_PATHS } from '../../../../../shared/window-content.ts'

export type LinkTarget =
  { kind: 'web'; url: string; loopback: boolean } | { kind: 'file'; path: string }

const MAX_LENGTH = 8192
/** Longer than names on a screen are; a wrapped blob of text must not fill the file check. */
const MAX_NAME = 1024
const controls = /[\x00-\x1f\x7f-\x9f]/u
const pairs = [
  ['(', ')'],
  ['（', '）'],
  ['[', ']'],
  ['{', '}'],
] as const

function loopback(url: URL) {
  const host = url.hostname.toLowerCase().replace(/\.$/u, '')
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    /^127(?:\.\d{1,3}){3}$/u.test(host) ||
    host === '[::1]' ||
    host === '0.0.0.0' ||
    host === '[::]' ||
    /^\[::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0)\]$/u.test(host)
  )
}

/**
 * What a URI opens: http(s) on the web, or a file on the terminal's own connection. The host of a
 * file URI never selects another machine.
 */
export function linkTarget(uri: string): LinkTarget | undefined {
  if (uri.length > MAX_LENGTH || controls.test(uri)) return
  let url: URL
  try {
    url = new URL(uri)
  } catch {
    return
  }
  if (url.username || url.password) return
  if (url.protocol === 'http:' || url.protocol === 'https:')
    return { kind: 'web', url: url.href, loopback: loopback(url) }
  if (url.protocol !== 'file:' || url.port) return
  const path = fileUrlPath(url.pathname)
  return path ? { kind: 'file', path: normalizePath(path) } : undefined
}

/** A public web address the browser can open directly; connection-local services need forwarding. */
export function publicWebUrl(value: string): string | undefined {
  const target = linkTarget(value)
  return target?.kind === 'web' && !target.loopback ? target.url : undefined
}

export interface LinkActions {
  openWeb(url: string): void
  forwardWeb(url: string): void
  openFile(path: string): void
}

export function activateLink(uri: string, actions: LinkActions): boolean {
  const target = linkTarget(uri)
  if (!target) return false
  if (target.kind === 'file') actions.openFile(target.path)
  else if (target.loopback) actions.forwardWeb(target.url)
  else actions.openWeb(target.url)
  return true
}

const count = (value: string, character: string) => value.split(character).length - 1

/** Sentence punctuation and an unmatched closing bracket belong to the prose around a target. */
function trimEnd(value: string): string {
  const unmatched = new Map<string, number>(
    pairs.map(([open, close]) => [close, count(value, close) - count(value, open)]),
  )
  let end = value.length
  for (; end; end--) {
    const last = value[end - 1]!,
      extra = unmatched.get(last) ?? 0
    if (extra > 0) unmatched.set(last, extra - 1)
    else if (!/[.,;:!?*。，、；：！？]/u.test(last)) break
  }
  return value.slice(0, end)
}

/** A web address found in a text, as UTF-16 offsets. */
export interface DetectedLink {
  start: number
  end: number
  uri: string
}

/** The web addresses written in a text; an address stops at a pane or table border. */
export function detectLinks(text: string): DetectedLink[] {
  const links: DetectedLink[] = []
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`\x00-\x1f\x7f-\x9f─-▟]+/giu)) {
    const uri = trimEnd(match[0])
    if (linkTarget(uri)?.kind === 'web')
      links.push({ start: match.index, end: match.index + uri.length, uri })
  }
  return links
}

/** A slash, or a file extension with a letter in it, possibly before a line number. */
const pathLike = /[/\\]|\.\p{N}*\p{L}[\p{L}\p{N}_-]{0,15}(?:$|[:(#])/u
/** From where a line number, or what a program prints after a name, starts. */
const location = /(?:(?<=\.[\p{L}\p{N}_-]+)[:(#]|:\d|#L\d).*$/su
/** `@` before a file reference, or a label such as `--config=` and `error:`. */
const label = /^(?:@|(?![a-z]:[/\\])[^/\\.]*[=:，。、；：](?!\/\/)\s*)/iu

/** A name as it is written, then without a line number after its last part, or after any part. */
const located = (written: string) => [
  written,
  written.replace(/[^/\\]+$/u, (last) => last.replace(location, '')),
  written.replace(location, ''),
]

/** The paths of a file hyperlink, to try in order. */
export function linkedFile(uri: string): string[] {
  const found = located(uri).flatMap((value) => {
    const target = linkTarget(value)
    return target?.kind === 'file' ? [target.path] : []
  })
  return [...new Set(found)]
}

/** The paths a written name may mean, the most literal one first. */
function paths(written: string, cwd: string | undefined): string[] {
  if (written.length > MAX_NAME) return []
  let name = trimEnd(written.trim()).replace(/^\*+/u, '')
  for (const [open, close] of pairs)
    if (name.startsWith(open) && count(name, open) > count(name, close)) name = name.slice(1)
  name = name.replace(/\\([\\ "'`])/gu, '$1')
  const found = [name, name.replace(label, '')].flatMap(located).flatMap((value) => {
    if (/^file:\/\//iu.test(value)) return linkedFile(value)
    if (
      /[<>]|:\/\/|[/\\]$/u.test(value) ||
      controls.test(value) ||
      !/\p{L}/u.test(value) ||
      !(pathLike.test(value) || name.startsWith('@'))
    )
      return []
    if (/^~[/\\]/u.test(value)) return [value.replaceAll('\\', '/')]
    if (isAbsolutePath(value)) return [normalizePath(value)]
    return cwd ? [resolvePath(cwd, value)] : []
  })
  return [...new Set(found.filter(isConnectionPath))]
}

/** A place in a text that may name a file. */
export interface NamedFile {
  start: number
  /** The line breaks it goes over: the more, the less likely it is one name. */
  breaks: number
  /** The paths to try in order. */
  paths: string[]
}

/** The contents of quotes and of matching brackets, which may hold spaces. */
function* enclosed(text: string): Generator<[start: number, value: string]> {
  for (const match of text.matchAll(/((?<!\w)'|(?<!\d)"|`)((?:(?!\1).)+)\1/gsu))
    yield [match.index + 1, match[2]!]
  const open: Array<{ close: string; start: number }> = []
  for (const { 0: character, index } of text.matchAll(/[()（）[\]{}]/gu)) {
    const close = pairs.find(([start]) => start === character)?.[1]
    if (close) open.push({ close, start: index + 1 })
    else if (open.at(-1)?.close === character) {
      const { start } = open.pop()!
      if (index - start <= MAX_NAME) yield [start, text.slice(start, index)]
    }
  }
}

/** The files a text of `paneTexts` may name, in the order they are written. */
export function namedFiles(text: string, cwd: string | undefined): NamedFile[] {
  const found: NamedFile[] = []
  const add = (start: number, written: string) => {
    const breaks = count(written, '\n')
    // Wrapping drops the space it breaks at, but none stood after a separator.
    const joined = written.replace(/(?<=[/\\-])\n/gu, '')
    for (const reading of new Set([joined.replaceAll('\n', ''), joined.replaceAll('\n', ' ')]))
      found.push({ start, breaks, paths: paths(reading, cwd) })
  }
  for (const [start, value] of enclosed(text)) add(start, value)
  // A row that is one name with spaces, as listings print it.
  for (const { 0: row, 1: mark, index } of text.matchAll(/^((?:[-*+•]|\d{1,4}[.)])\s+)?.+/gmu)) {
    const name = row.slice(mark?.length ?? 0),
      start = index + row.length - name.length
    if (!/\s/u.test(name) || !(/^[^\s"'`]*[/\\]/u.test(name) || pathLike.test(name.slice(-17))))
      continue
    add(start, name)
    const next = /^\n.+/u.exec(text.slice(index + row.length))
    if (next) add(start, name + next[0])
  }
  for (const { 0: word, index } of text.matchAll(/(?:\\ |[^\s<>"'`]|\n)+/gu)) {
    if (!/[/\\.@]/u.test(word)) continue
    const parts = [...word.matchAll(/.+/gu)]
    // Fewest breaks first; the bound keeps a screen of tiny rows cheap.
    let left = MAX_CHECKED_PATHS + 1
    for (let breaks = 0; breaks < parts.length && left > 0; breaks++)
      for (let i = 0; i + breaks < parts.length && left-- > 0; i++) {
        const last = parts[i + breaks]!,
          written = word.slice(parts[i]!.index, last.index + last[0].length)
        found.push({
          start: index + parts[i]!.index,
          breaks,
          paths: paths(written.replaceAll('\n', ''), cwd),
        })
      }
  }
  return found.sort((a, b) => a.start - b.start)
}
