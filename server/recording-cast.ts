// A window's composed screen as an asciicast v3 recording: the pure part, which knows nothing of
// files or windows. The recorder (recording.ts) feeds it grids, input and markers, and writes the
// lines it returns, segment by segment; a live stream (live.ts) sends them.
//
// Output is drawn the way a terminal would be driven to show the same screen: a frame names only
// the rows that changed since the one before it, each written whole from its first column with a
// style only where it changes, then the cursor. A segment starts from nothing, so its first frame
// clears the screen and writes every row. Canvas's own selection highlight is the viewer's, not
// the window's, and is left out; so are links and images, which players do not show.
import { terminalThemes, cssColour, type TerminalMode } from '../shared/terminal-theme.ts'
import type { CellData, FrameData } from './herdr/wire.ts'
import { cellWidth } from './ghostty/module.ts'
import { SELECTED } from './herdr/screen.ts'

const CSI = '\x1b['
const controls = /[\x00-\x1f\x7f-\x9f]/gu

// Herdr's modifier bits, as its cell messages and Core's composition both use them.
const BOLD = 1
const DIM = 2
const ITALIC = 4
const UNDERLINE = 8
const BLINK = 16
const RAPID_BLINK = 32
const INVERSE = 64
const INVISIBLE = 128
const STRIKE = 256
/** What a blank cell's look depends on beyond its background: these draw on a space too. */
const VISIBLE_ON_BLANK = UNDERLINE | INVERSE | STRIKE

/** SGR parameters for one herdr colour word, as foreground (38) or background (48). */
function colour(value: number, layer: 38 | 48): string[] {
  const tag = value >>> 24
  if (tag === 2) {
    const rgb = value & 0xffffff
    return [
      String(layer),
      '2',
      String((rgb >> 16) & 255),
      String((rgb >> 8) & 255),
      String(rgb & 255),
    ]
  }
  if (tag === 1) return [String(layer), '5', String(value & 255)]
  // A name is the default (left out after a reset) or one of the sixteen ANSI colours.
  const named = value & 255
  if (named === 0 || named > 16) return []
  const index = named - 1
  return [String((layer === 38 ? 30 : 40) + (index < 8 ? index : 60 + index - 8))]
}

/** The one SGR sequence that sets a cell's whole style from a reset. */
export function styleSequence(cell: Pick<CellData, 'fg' | 'bg' | 'modifier'>): string {
  const modifier = cell.modifier & ~SELECTED
  const parameters = ['0']
  if (modifier & BOLD) parameters.push('1')
  if (modifier & DIM) parameters.push('2')
  if (modifier & ITALIC) parameters.push('3')
  if (modifier & UNDERLINE) parameters.push('4')
  if (modifier & BLINK) parameters.push('5')
  if (modifier & RAPID_BLINK) parameters.push('6')
  if (modifier & INVERSE) parameters.push('7')
  if (modifier & INVISIBLE) parameters.push('8')
  if (modifier & STRIKE) parameters.push('9')
  parameters.push(...colour(cell.fg, 38), ...colour(cell.bg, 48))
  return `${CSI}${parameters.join(';')}m`
}

const styleKey = (cell: CellData) => `${cell.fg}/${cell.bg}/${cell.modifier & ~SELECTED}`

/** A cell nothing would draw on: a blank on the default background. */
const blank = (cell: CellData) =>
  (cell.skip || cell.symbol === ' ' || cell.symbol === '') &&
  cell.bg >>> 24 === 0 &&
  ((cell.bg & 255) === 0 || (cell.bg & 255) > 16) &&
  !(cell.modifier & VISIBLE_ON_BLANK)

/** One row from its first column: styles where they change, and the blank end erased. */
function row(grid: FrameData, y: number): string {
  const offset = y * grid.width
  let end = grid.width
  while (end > 0 && blank(grid.cells[offset + end - 1]!)) end--
  let out = '',
    style = ''
  for (let x = 0; x < end; x++) {
    const cell = grid.cells[offset + x]!
    const key = styleKey(cell)
    if (key !== style) {
      out += styleSequence(cell)
      style = key
    }
    // A continuation that no wide cell claimed is a blank; a wide glyph claims the next column,
    // and one at the right edge, which a terminal would wrap, is shown as a blank too.
    const symbol = cell.skip || !cell.symbol ? ' ' : cell.symbol.replace(controls, ' ')
    const wide = (symbol.length > 1 || symbol.charCodeAt(0) > 0x2ff) && cellWidth(symbol) > 1
    if (wide && x + 1 >= grid.width) out += ' '
    else {
      out += symbol
      if (wide) x++
    }
  }
  return out + (end < grid.width ? `${CSI}0m${CSI}K` : `${CSI}0m`)
}

function sameRow(before: FrameData, after: FrameData, y: number): boolean {
  const end = (y + 1) * after.width
  for (let index = y * after.width; index < end; index++) {
    const a = before.cells[index]!,
      b = after.cells[index]!
    if (
      a !== b &&
      (a.symbol !== b.symbol ||
        a.fg !== b.fg ||
        a.bg !== b.bg ||
        (a.modifier & ~SELECTED) !== (b.modifier & ~SELECTED) ||
        a.skip !== b.skip)
    )
      return false
  }
  return true
}

/** Where the cursor is shown, or nothing when it is not: DECSCUSR shape, then position. */
function cursor(grid: FrameData): string {
  const value = grid.cursor
  if (!value?.visible || value.x >= grid.width || value.y >= grid.height) return `${CSI}?25l`
  const shape = value.shape <= 6 ? value.shape : 0
  return `${CSI}${shape} q${CSI}${value.y + 1};${value.x + 1}H${CSI}?25h`
}

/**
 * What brings a terminal showing `before` to `after`: every row when there was nothing before or
 * the size changed, else the rows that differ; the cursor last, since writing moves it. Nothing,
 * when the two show the same.
 */
export function frameOutput(after: FrameData, before?: FrameData): string {
  const full = !before || before.width !== after.width || before.height !== after.height
  let out = full ? `${CSI}0m${CSI}H${CSI}2J` : ''
  for (let y = 0; y < after.height; y++)
    if (full || !sameRow(before, after, y)) out += `${CSI}${y + 1};1H${row(after, y)}`
  const place = cursor(after)
  return out || full || place !== cursor(before!) ? out + place : ''
}

/**
 * Event times as asciicast v3 intervals, whole milliseconds. Each is rounded from the absolute
 * time and the one rounded before it, so rounding never accumulates: the recording's clock stays
 * within half a millisecond of the window's however many events it holds.
 */
export class CastClock {
  /** @param written The time of the event before the first, when the clock goes on from one. */
  private last

  constructor(last = 0) {
    this.last = last
  }
  /** The time, in whole milliseconds, of the last event. */
  get written() {
    return this.last
  }
  /** Seconds since the previous event, for one at `at` milliseconds; never negative. */
  interval(at: number): number {
    const next = Math.max(this.last, Math.round(at))
    const step = next - this.last
    this.last = next
    return step / 1000
  }
}

/** Event codes: output, input, resize, marker and exit. */
export type CastCode = 'o' | 'i' | 'r' | 'm' | 'x'

/** One event line. Text is made well-formed first, so the file is always valid UTF-8. */
export const castLine = (interval: number, code: CastCode, data: string) =>
  `${JSON.stringify([interval, code, data.toWellFormed()])}\n`

/** The header line: the size the first event finds the terminal at, and where it came from. */
export function castHeader(header: {
  cols: number
  rows: number
  /** Unix seconds, when the first event happened. */
  timestamp: number
  title?: string
  theme: TerminalMode
}): string {
  const theme = terminalThemes[header.theme]
  return `${JSON.stringify({
    version: 3,
    term: {
      cols: header.cols,
      rows: header.rows,
      type: 'xterm-256color',
      theme: {
        fg: cssColour(theme.foreground),
        bg: cssColour(theme.background),
        palette: theme.ansi.map(cssColour).join(':'),
      },
    },
    timestamp: header.timestamp,
    ...(header.title ? { title: header.title.toWellFormed() } : {}),
  })}\n`
}

/** The most frames a second a cast keeps: smooth to watch, without a frame per redraw. */
const FRAME_MS = 1000 / 30

/** The events that show a window's screen as it changes: at most so often, the newest grid. */
export class CastFrames {
  /** The size the last event left the terminal at. */
  size: { cols: number; rows: number }
  /** The screen as last shown, and the newest one not yet shown. */
  private scene?: FrameData
  private latest?: FrameData
  private timer?: ReturnType<typeof setTimeout>
  private shownAt = -Infinity
  private readonly emit
  private readonly accepts

  constructor(
    size: { cols: number; rows: number },
    emit: (code: 'o' | 'r', data: string) => void,
    /** Whether a frame may be sent now; one that may not waits for the stream to take it. */
    accepts: () => boolean = () => true,
  ) {
    this.size = size
    this.emit = emit
    this.accepts = accepts
  }

  /** A grid the window showed. */
  show(grid: FrameData) {
    this.latest = grid
    if (this.timer) return
    const wait = Math.max(0, FRAME_MS - (performance.now() - this.shownAt))
    this.timer = setTimeout(() => this.flush(), wait)
  }
  /** Shows the newest grid now rather than when its frame is due; one not taken now waits for the next try. */
  flush() {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.latest) return
    if (!this.accepts()) {
      this.timer = setTimeout(() => this.flush(), FRAME_MS)
      return
    }
    const grid = this.latest
    this.latest = undefined
    this.shownAt = performance.now()
    if (grid.width !== this.size.cols || grid.height !== this.size.rows) {
      this.size = { cols: grid.width, rows: grid.height }
      this.emit('r', `${grid.width}x${grid.height}`)
    }
    const output = frameOutput(grid, this.scene)
    this.scene = grid
    if (output) this.emit('o', output)
  }
  /** Shows the whole screen again, for a segment that starts from nothing. */
  restart() {
    if (this.scene) this.emit('o', frameOutput(this.scene))
  }
  /** Nothing more will be shown on this stream. */
  close() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.latest = undefined
  }
}

/** An event line read back: its interval, and the rest of the line as written. */
export function readInterval(line: string): { interval: number; rest: string } | undefined {
  const match = /^\[([0-9.]+),([\s\S]*)$/u.exec(line)
  return match ? { interval: Number(match[1]), rest: match[2]! } : undefined
}

/** The same event line at another interval. */
export const withInterval = (line: string, interval: number) => {
  const event = readInterval(line)
  return event ? `[${interval},${event.rest}` : line
}

/** A recorded stretch: when it began in recording time, and how many bytes it holds. */
export interface RingSegment {
  at: number
  bytes: number
}

/**
 * How many of a dashcam's oldest segments to drop: each one while the ones after it still cover
 * the seconds it keeps, or while all of them hold more bytes than it keeps. The newest segment,
 * still being written, is never dropped.
 */
export function ringTrim(
  segments: readonly RingSegment[],
  now: number,
  keep: { seconds: number; bytes: number },
): number {
  let drop = 0,
    bytes = segments.reduce((total, segment) => total + segment.bytes, 0)
  while (drop < segments.length - 1) {
    const covered = now - segments[drop + 1]!.at
    if (bytes <= keep.bytes && covered < keep.seconds * 1000) break
    bytes -= segments[drop]!.bytes
    drop++
  }
  return drop
}

/**
 * Where a normal recording stands against its caps: within them, near one (a tenth of it or a
 * minute of time, whichever is more), or at one. Told to go on regardless, it is never stopped by
 * them.
 */
export function capState(
  recorded: { ms: number; bytes: number },
  caps: { maxSeconds: number; maxBytes: number },
  unlimited: boolean,
): 'within' | 'near' | 'reached' {
  if (unlimited) return 'within'
  const seconds = recorded.ms / 1000
  if (seconds >= caps.maxSeconds || recorded.bytes >= caps.maxBytes) return 'reached'
  const nearTime = Math.max(caps.maxSeconds * 0.1, Math.min(60, caps.maxSeconds))
  return caps.maxSeconds - seconds <= nearTime ||
    caps.maxBytes - recorded.bytes <= caps.maxBytes * 0.1
    ? 'near'
    : 'within'
}
