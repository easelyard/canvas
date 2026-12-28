/**
 * Reads what a browser sends a terminal (keys, paste, focus reports and mouse reports, as a VT
 * terminal would receive them) into the native input events both runtimes accept.
 */
import { MAX_TERMINAL_PASTE_BYTES as MAX_PENDING } from '../../shared/paste.ts'
import type { ClientKeyCode, ClientMouseKind, ClientPaneInputEvent } from './wire.ts'

export const SHIFT = 1,
  CONTROL = 2
const ALT = 4,
  SUPER = 8
export type Mouse = {
  column: number
  row: number
  modifiers: number
  kind: ClientMouseKind | 'Release'
}
export type ParsedInput = { event: ClientPaneInputEvent } | { mouse: Mouse } | { focus: boolean }

function key(code: ClientKeyCode, modifiers = 0): ClientPaneInputEvent {
  return {
    Key: {
      code,
      modifiers,
      kind: 'Press',
      repeat_count: 1,
      shifted_codepoint: null,
      generated_text: null,
      tracks_release: false,
      physical_key_id: null,
      windows_record: null,
    },
  }
}
function modifiers(value = 1) {
  const bits = value - 1
  return (
    (bits & 1 ? SHIFT : 0) |
    (bits & 2 ? ALT : 0) |
    (bits & 4 ? CONTROL : 0) |
    (bits & 8 ? SUPER : 0)
  )
}
function character(value: string, extra = 0): ClientPaneInputEvent {
  const code = value.codePointAt(0)!
  if (code === 13) return key('Enter', extra)
  if (code === 9) return key('Tab', extra)
  if (code === 27) return key('Esc', extra)
  if (code === 127) return key('Backspace', extra)
  if (code === 0) return key({ Char: ' ' }, extra | CONTROL)
  if (code < 27) return key({ Char: String.fromCharCode(code + 96) }, extra | CONTROL)
  if (code < 32) return key({ Char: ['[', '\\', ']', '^', '_'][code - 27]! }, extra | CONTROL)
  return key({ Char: value }, extra | (/^[A-Z]$/.test(value) ? SHIFT : 0))
}
function extendedCharacter(value: number, modifiers: number): ClientPaneInputEvent {
  const code: ClientKeyCode =
    value === 8 || value === 127
      ? 'Backspace'
      : value === 9
        ? 'Tab'
        : value === 13
          ? 'Enter'
          : value === 27
            ? 'Esc'
            : { Char: String.fromCodePoint(value) }
  return key(code, modifiers)
}
function scalarLength(bytes: Buffer, start: number) {
  const first = bytes[start]!
  return first < 0x80
    ? 1
    : first >= 0xc2 && first <= 0xdf
      ? 2
      : first >= 0xe0 && first <= 0xef
        ? 3
        : first >= 0xf0 && first <= 0xf4
          ? 4
          : 1
}
function mouse(buttons: number, column: number, row: number, released: boolean): Mouse | undefined {
  if (
    ![buttons, column, row].every(Number.isSafeInteger) ||
    buttons < 0 ||
    column < 1 ||
    row < 1 ||
    column > 65536 ||
    row > 65536
  )
    return
  const mods = (buttons & 4 ? SHIFT : 0) | (buttons & 8 ? ALT : 0) | (buttons & 16 ? CONTROL : 0)
  const button = (['Left', 'Middle', 'Right'] as const)[buttons & 3]
  const kind: Mouse['kind'] =
    buttons & 64
      ? (['ScrollUp', 'ScrollDown', 'ScrollLeft', 'ScrollRight'] as const)[buttons & 3]!
      : released
        ? button
          ? { Up: button }
          : 'Release'
        : buttons & 32
          ? button
            ? { Drag: button }
            : 'Moved'
          : button
            ? { Down: button }
            : 'Release'
  return { kind, column: column - 1, row: row - 1, modifiers: mods }
}

/** Where a control string ends: its ESC \\, or a bell too when the introducer accepts one. */
function terminator(bytes: Buffer, from: number, bellAllowed: boolean) {
  const st = bytes.indexOf('\x1b\\', from),
    bell = bellAllowed ? bytes.indexOf(7, from) : -1
  return bell >= 0 && (st < 0 || bell < st) ? bell + 1 : st >= 0 ? st + 2 : -1
}

const KEYPAD: Record<string, string> = {
  p: '0',
  q: '1',
  r: '2',
  s: '3',
  t: '4',
  u: '5',
  v: '6',
  w: '7',
  x: '8',
  y: '9',
  n: '.',
  l: ',',
  m: '-',
  k: '+',
  j: '*',
  o: '/',
}
const CURSOR: Record<string, ClientKeyCode> = {
  A: 'Up',
  B: 'Down',
  C: 'Right',
  D: 'Left',
  H: 'Home',
  F: 'End',
  P: { F: 1 },
  Q: { F: 2 },
  R: { F: 3 },
  S: { F: 4 },
}
const TILDE: Record<number, ClientKeyCode> = {
  1: 'Home',
  2: 'Insert',
  3: 'Delete',
  4: 'End',
  5: 'PageUp',
  6: 'PageDown',
  7: 'Home',
  8: 'End',
  11: { F: 1 },
  12: { F: 2 },
  13: { F: 3 },
  14: { F: 4 },
  15: { F: 5 },
  17: { F: 6 },
  18: { F: 7 },
  19: { F: 8 },
  20: { F: 9 },
  21: { F: 10 },
  23: { F: 11 },
  24: { F: 12 },
}

const isScalar = (value: number) =>
  value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)

function keypadKey(final: string, extra: number): ClientPaneInputEvent | undefined {
  if (KEYPAD[final]) return character(KEYPAD[final], extra)
  if (final === 'M') return key('Enter', extra)
}

function cursorKey(values: number[], final: string): ClientKeyCode | undefined {
  const code = CURSOR[final]
  return code && (!values.length || (values.length <= 2 && values[0] === 1)) ? code : undefined
}

function tildeKey(values: number[], mods: number): ClientPaneInputEvent | undefined {
  if (TILDE[values[0]!] && values.length <= 2) return key(TILDE[values[0]!]!, mods)
  if (values.length === 3 && values[0] === 27 && isScalar(values[2]!))
    return extendedCharacter(values[2]!, mods)
}

/** An Escape this long alone is the key, not the start of a sequence. */
const ESCAPE_MS = 35

/**
 * Outer xterm bytes are decoded once; herdr encodes semantic keys for each child. A paste or a
 * terminal reply over MAX_PENDING is dropped whole.
 */
export class VtInputParser implements Disposable {
  private pending = Buffer.alloc(0)
  private paste: Buffer[] | undefined
  private pasteBytes = 0
  private discardPaste = false
  private discardControl?: boolean
  private escapeTimer?: ReturnType<typeof setTimeout>
  private disposed = false
  private readonly emit

  constructor(emit: (input: ParsedInput) => void) {
    this.emit = emit
  }

  write(data: string | Buffer) {
    if (this.disposed || !data.length) return
    clearTimeout(this.escapeTimer)
    this.pending = Buffer.concat([
      this.pending,
      typeof data === 'string' ? Buffer.from(data) : data,
    ])
    this.parse()
    if (
      this.pending.length === 1 &&
      this.pending[0] === 27 &&
      !this.paste &&
      this.discardControl === undefined
    ) {
      this.escapeTimer = setTimeout(() => {
        this.escapeTimer = undefined
        this.flushEscape()
      }, ESCAPE_MS)
      this.escapeTimer.unref()
    }
  }
  flushEscape() {
    if (
      !this.disposed &&
      this.pending.length === 1 &&
      this.pending[0] === 27 &&
      !this.paste &&
      this.discardControl === undefined
    ) {
      this.pending = Buffer.alloc(0)
      this.emit({ event: key('Esc') })
    }
  }
  private consume(bytes: number) {
    this.pending = this.pending.subarray(bytes)
  }
  private parse() {
    while (this.pending.length) {
      if (this.discardControl !== undefined) {
        if (!this.discardControlSequence()) return
      } else if (this.paste) {
        if (!this.takePaste()) return
      } else if (this.pending[0] !== 27) {
        if (!this.takePlainText()) return
      } else if (!this.takeEscape()) return
    }
  }
  /** Drops a control string that was too long to keep, up to its terminator. */
  private discardControlSequence() {
    const end = terminator(this.pending, 0, !!this.discardControl)
    if (end < 0) {
      this.pending = this.pending.subarray(Math.max(0, this.pending.length - 1))
      return false
    }
    this.consume(end)
    this.discardControl = undefined
    return true
  }
  /** Takes what arrived of a bracketed paste; false waits for more bytes. */
  private takePaste() {
    const end = this.pending.indexOf('\x1b[201~')
    // Retain enough bytes for an end marker split across network frames.
    const count = end < 0 ? Math.max(0, this.pending.length - 5) : end
    if (!this.discardPaste && this.pasteBytes + count > MAX_PENDING) {
      this.paste = []
      this.pasteBytes = 0
      this.discardPaste = true
    }
    if (!this.discardPaste && count) {
      this.paste!.push(this.pending.subarray(0, count))
      this.pasteBytes += count
    }
    this.consume(end < 0 ? count : end + 6)
    if (end < 0) return false
    const text = !this.discardPaste ? Buffer.concat(this.paste!).toString('utf8') : undefined
    this.paste = undefined
    this.pasteBytes = 0
    this.discardPaste = false
    if (text !== undefined) this.emit({ event: { Paste: text } })
    return true
  }
  /** Emits text outside any escape sequence, one scalar at a time. */
  private takePlainText() {
    const count = scalarLength(this.pending, 0)
    if (this.pending.length < count) return false
    const value = this.pending.subarray(0, count).toString('utf8')
    this.consume(count)
    this.emit({ event: count > 1 ? { TextCommit: value } : character(value) })
    return true
  }
  /** Emits a lone Escape, or takes the sequence that starts with one. */
  private takeEscape() {
    if (this.pending.length < 2) return false
    let offset = 0,
      extra = 0
    if (this.pending[1] === 27) {
      if (this.pending.length < 3) return this.emitEscape()
      if (this.pending[2] === 91 || this.pending[2] === 79) {
        offset = 1
        extra = ALT
      } else return this.emitEscape()
    }
    const introducer = this.pending[offset + 1]
    if (introducer === 91 || introducer === 79) return this.takeCsi(offset, introducer, extra)
    // Terminal replies (OSC/DCS/APC) are not keyboard input.
    if (introducer !== undefined && [93, 80, 95, 94].includes(introducer))
      return this.takeReply(introducer)
    return this.takeAltText()
  }
  private emitEscape() {
    this.consume(1)
    this.emit({ event: key('Esc') })
    return true
  }
  /** Takes one CSI or SS3 sequence; false waits for more bytes. */
  private takeCsi(offset: number, introducer: number, extra: number) {
    if (this.pending.length <= offset + 2) return false
    if (introducer === 91 && this.pending[offset + 2] === 77) return this.takeOldMouse(offset)
    let end = offset + 2
    while (end < this.pending.length && (this.pending[end]! < 0x40 || this.pending[end]! > 0x7e))
      end++
    if (end === this.pending.length) {
      // No key is this long: the rest is not worth waiting for.
      if (end > 128) this.consume(end)
      return false
    }
    const body = this.pending.subarray(offset + 2, end).toString('ascii')
    const final = String.fromCharCode(this.pending[end]!)
    this.consume(end + 1)
    this.csiEvent(introducer, body, final, extra)
    return true
  }
  /** The original X10 mouse report: ESC [ M and three bytes. */
  private takeOldMouse(offset: number) {
    if (this.pending.length < offset + 6) return false
    const event = mouse(
      this.pending[offset + 3]! - 32,
      this.pending[offset + 4]! - 32,
      this.pending[offset + 5]! - 32,
      false,
    )
    this.consume(offset + 6)
    if (event) this.emit({ mouse: event })
    return true
  }
  private csiEvent(introducer: number, body: string, final: string, extra: number) {
    if (introducer === 91 && body === '200' && final === '~') {
      this.paste = []
      return
    }
    if (introducer === 91 && !body && (final === 'I' || final === 'O')) {
      this.emit({ focus: final === 'I' })
      return
    }
    if (introducer === 91 && body.startsWith('<') && (final === 'M' || final === 'm')) {
      const match = /^<(\d+);(\d+);(\d+)$/.exec(body)
      const event =
        match && mouse(Number(match[1]), Number(match[2]), Number(match[3]), final === 'm')
      if (event) this.emit({ mouse: event })
      return
    }
    const event = this.sequence(body, final, introducer === 79, extra)
    if (event) this.emit({ event })
  }
  /** Drops a terminal reply up to its terminator, or discards one too long to wait for. */
  private takeReply(introducer: number) {
    const end = terminator(this.pending, 2, introducer === 93)
    if (end < 0) {
      if (this.pending.length > MAX_PENDING) {
        this.discardControl = introducer === 93
        this.pending = this.pending.subarray(this.pending.length - 1)
      }
      return false
    }
    this.consume(end)
    return true
  }
  /** Alt with a printable scalar, as terminals send it. */
  private takeAltText() {
    const count = scalarLength(this.pending, 1)
    if (this.pending.length < count + 1) return false
    const value = this.pending.subarray(1, count + 1).toString('utf8')
    this.consume(count + 1)
    for (const scalar of value) this.emit({ event: character(scalar, ALT) })
    return true
  }
  private sequence(
    body: string,
    final: string,
    ss3: boolean,
    extra: number,
  ): ClientPaneInputEvent | undefined {
    if (ss3 && !body) {
      const keypad = keypadKey(final, extra)
      if (keypad) return keypad
    }
    if (!/^[0-9;]*$/.test(body)) return
    const values = body ? body.split(';').map(Number) : []
    if (values.some((value) => !Number.isSafeInteger(value))) return
    const mods = extra | modifiers(values[1] || 1)
    const cursor = cursorKey(values, final)
    if (cursor) return key(cursor, mods)
    if (final === 'Z' && !body) return key('BackTab', extra | SHIFT)
    if (final === '~') return tildeKey(values, mods)
    if (final === 'u' && values.length <= 2 && isScalar(values[0]!))
      return extendedCharacter(values[0]!, mods)
  }
  private reset() {
    clearTimeout(this.escapeTimer)
    this.pending = Buffer.alloc(0)
    this.paste = undefined
    this.pasteBytes = 0
    this.discardPaste = false
    this.discardControl = undefined
  }
  [Symbol.dispose]() {
    this.disposed = true
    this.reset()
  }
}
