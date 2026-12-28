import test from 'node:test'
import assert from 'node:assert/strict'
import { GhosttyTerminal } from './ghostty/terminal.ts'
import type { CellData, FrameData } from './herdr/wire.ts'
import {
  CastClock,
  CastFrames,
  capState,
  castHeader,
  castLine,
  frameOutput,
  readInterval,
  ringTrim,
  styleSequence,
  withInterval,
} from './recording-cast.ts'

/** A terminal that runs `text`, read back as the grid a window would show. */
function screen(cols: number, rows: number, ...writes: string[]): FrameData {
  const terminal = new GhosttyTerminal(cols, rows, 0)
  try {
    for (const write of writes) terminal.write(write)
    const cursor = terminal.cursor()
    return {
      width: cols,
      height: rows,
      cells: terminal.read().flatMap((row) => row.cells),
      cursor: cursor ?? null,
      hyperlinks: [],
      graphics: Buffer.alloc(0),
    }
  } finally {
    terminal.free()
  }
}
/** What a player shows after the recording's output so far: another terminal, fed only that. */
const replay = (grid: FrameData, ...outputs: string[]) =>
  screen(grid.width, grid.height, ...outputs)
const look = (cell: CellData) => [cell.symbol, cell.fg, cell.bg, cell.modifier, cell.skip]
function assertShows(actual: FrameData, expected: FrameData) {
  assert.deepEqual(actual.cells.map(look), expected.cells.map(look))
  const where = (grid: FrameData) =>
    grid.cursor?.visible ? [grid.cursor.x, grid.cursor.y, grid.cursor.shape] : 'hidden'
  assert.deepEqual(where(actual), where(expected))
}

test('a frame replays as the same screen: text, wide and combined cells, styles and colours', () => {
  const grid = screen(
    20,
    4,
    'plain \x1b[1;3;31mbold\x1b[0m\r\n',
    '\x1b[2;4;7;9;5;8mx\x1b[0;38;2;1;2;3;48;5;200m rgb \x1b[0m中é👨‍👩‍👧\r\n',
    '\x1b[44m\x1b[Kfilled\x1b[0m\r\n',
    '\x1b[4 q\x1b[4;3Hcursor',
  )
  assertShows(replay(grid, frameOutput(grid)), grid)
})

test('a frame names only the rows that changed, and nothing when nothing did', () => {
  const before = screen(12, 3, 'one\r\ntwo\r\nthree')
  const after = screen(12, 3, 'one\r\nTWO!\r\nthree')
  const output = frameOutput(after, before)
  assert.match(output, /\x1b\[2;1H/u)
  assert.doesNotMatch(output, /\x1b\[[13];1H/u, 'unchanged rows are left as they are')
  assert.doesNotMatch(output, /\x1b\[2J/u, 'a change is not a new screen')
  assertShows(replay(after, frameOutput(before), output), after)
  assert.equal(frameOutput(after, after), '')
  // The cursor alone moving is still a change.
  const moved = screen(12, 3, 'one\r\nTWO!\r\nthree\x1b[1;1H')
  assertShows(replay(moved, frameOutput(after), frameOutput(moved, after)), moved)
})

test('a resized screen is drawn whole, and a wide glyph at the edge never wraps', () => {
  const small = screen(6, 2, 'abc')
  const large = screen(9, 3, 'abcdefgh中')
  const output = frameOutput(large, small)
  assert.match(output, /\x1b\[2J/u)
  assertShows(replay(large, output), large)
  // A glyph two columns wide in the last one shows as a blank, and the next row stays put.
  const edge: FrameData = { ...screen(3, 2, 'ab'), cursor: null }
  const cells = [...edge.cells]
  cells[2] = { ...cells[2]!, symbol: '中' }
  cells[3] = { ...cells[3]!, symbol: 'z' }
  const shown = replay(edge, frameOutput({ ...edge, cells }))
  assert.deepEqual(
    shown.cells.map((cell) => cell.symbol),
    ['a', 'b', ' ', 'z', ' ', ' '],
  )
})

test("Canvas's own selection is not recorded, and controls in a cell cannot act", () => {
  const grid = screen(4, 1, 'ab')
  const cells = grid.cells.map((cell, index) =>
    index === 0 ? { ...cell, modifier: cell.modifier | (1 << 9), symbol: '\x07' } : cell,
  )
  const output = frameOutput({ ...grid, cells })
  assert.doesNotMatch(output, /\x07/u)
  assert.equal(styleSequence(cells[0]!), styleSequence(grid.cells[0]!))
})

test('intervals are whole milliseconds that never drift, however many events', () => {
  const clock = new CastClock()
  let total = 0
  for (let event = 1; event <= 1000; event++) total += clock.interval(event * 0.4)
  // 400 ms in all, each interval a whole millisecond or none.
  assert.equal(Math.round(total * 1000), 400)
  assert.equal(clock.written, 400)
  const steps = new CastClock(5)
  assert.deepEqual(
    [steps.interval(5.4), steps.interval(6.6), steps.interval(6.2), steps.interval(1006.5)],
    [0, 0.002, 0, 1.0],
  )
  assert.equal(steps.interval(2), 0, 'an earlier time is no step back')
})

test('lines are valid JSON and UTF-8 whatever text they carry', () => {
  // Text reaches the recorder as strings; one may hold a lone surrogate, which UTF-8 cannot.
  const line = castLine(0.25, 'o', 'é\ud800\x1b[0m')
  assert.equal(Buffer.from(line).toString('utf8'), line)
  assert.deepEqual(JSON.parse(line), [0.25, 'o', 'é�\x1b[0m'])
  assert.deepEqual(readInterval(line), { interval: 0.25, rest: '"o","é�\\u001b[0m"]\n' })
  assert.deepEqual(JSON.parse(withInterval(line, 0)), [0, 'o', 'é�\x1b[0m'])
  const header = JSON.parse(
    castHeader({ cols: 80, rows: 24, timestamp: 1, title: 'w', theme: 'light' }),
  )
  assert.equal(header.version, 3)
  assert.equal(header.term.theme.bg, '#f7f8fa')
  assert.equal(header.term.cols, 80)
  assert.equal(header.title, 'w')
})

test('a dashcam drops its oldest segments past either limit, never the one being written', () => {
  const segments = [0, 10, 20, 30, 40].map((seconds) => ({ at: seconds * 1000, bytes: 100 }))
  const keep = (seconds: number, bytes: number, now = 45_000) =>
    ringTrim(segments, now, { seconds, bytes })
  // The newest 30 seconds are in the last four segments; the oldest goes.
  assert.equal(keep(30, 1e9), 1)
  assert.equal(keep(5, 1e9), 4, 'the segment being written stays')
  assert.equal(keep(1e9, 250), 3, 'bytes are a limit of their own')
  assert.equal(keep(1e9, 1e9), 0)
  assert.equal(ringTrim([], 0, { seconds: 1, bytes: 1 }), 0)
})

test('a recording is near its cap within a tenth or a minute, and stops at it unless told not to', () => {
  const caps = { maxSeconds: 7200, maxBytes: 1000 }
  const at = (seconds: number, bytes = 0, unlimited = false) =>
    capState({ ms: seconds * 1000, bytes }, caps, unlimited)
  assert.equal(at(6000), 'within')
  assert.equal(at(6480), 'near', 'the last tenth of two hours')
  assert.equal(at(7200), 'reached')
  assert.equal(at(0, 900), 'near')
  assert.equal(at(0, 1000), 'reached')
  assert.equal(at(9000, 5000, true), 'within')
  // Of a five-minute cap the last minute is near, being more than its tenth.
  assert.equal(
    capState({ ms: 241_000, bytes: 0 }, { maxSeconds: 300, maxBytes: 1000 }, false),
    'near',
  )
})

test('a grid the stream cannot take waits for it, and the newest wins', async () => {
  const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  let accepts = false
  const sent: string[] = []
  const frames = new CastFrames(
    { cols: 12, rows: 3 },
    (_code, data) => sent.push(data),
    () => accepts,
  )
  frames.show(screen(12, 3, 'first'))
  frames.show(screen(12, 3, 'final'))
  await delay(80)
  assert.deepEqual(sent, [], 'nothing goes out while the stream cannot take it')
  accepts = true
  await delay(80)
  assert.equal(sent.length, 1)
  assert.match(sent[0]!, /final/u)
  assert.doesNotMatch(sent[0]!, /first/u)
  accepts = false
  frames.show(screen(12, 3, 'dropped'))
  frames.close()
  accepts = true
  await delay(80)
  assert.equal(sent.length, 1, 'a closed stream shows nothing more')
})
