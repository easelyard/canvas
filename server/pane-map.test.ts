import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contentCandidates } from '../shared/content-candidates.ts'
import { paneContent } from '../shared/pane-content.ts'
import { cellWidth } from './ghostty/module.ts'
import { composedFrame } from './herdr/screen.ts'
import type { ClientShellSnapshot, FrameData, PaneSurfaceFrame } from './herdr/wire.ts'
import { surfacePaneMap } from './pane-map.ts'
import { gridMirror } from './test-grid.ts'

/** What a browser reads of a window: its pane map over the frame it was painted. */
const windowContent = (surface: PaneSurfaceFrame, snapshot: ClientShellSnapshot, tabId: string) =>
  paneContent(
    gridMirror(composedFrame(surface)),
    surfacePaneMap(surface, snapshot, tabId, 'layout'),
  )!

function nativeFrame(): { surface: PaneSurfaceFrame; snapshot: ClientShellSnapshot } {
  const frame: FrameData = {
    width: 64,
    height: 3,
    cells: Array.from({ length: 192 }, () => ({
      symbol: ' ',
      fg: 0,
      bg: 0,
      modifier: 0,
      skip: false,
      hyperlink: null,
    })),
    cursor: null,
    hyperlinks: ['https://example.test/original'],
    graphics: Buffer.alloc(0),
  }
  const text = (x: number, y: number, value: string, hyperlink: number | null = null) => {
    for (const [i, symbol] of [...value].entries())
      frame.cells[y * 64 + x + i] = { ...frame.cells[y * 64 + x + i]!, symbol, hyperlink }
  }
  text(0, 0, '/outside.txt')
  text(1, 1, './left.txt')
  text(34, 1, './right.txt')
  text(1, 2, 'Open', 0)
  const panes = ['a', 'b'].map((id, i) => ({
    pane_id: id,
    content_revision: 1,
    rect: { x: i * 33, y: 0, width: 31, height: 3 },
    inner_rect: { x: 1 + i * 33, y: 1, width: 29, height: 2 },
    scrollbar_rect: null,
    scroll: null,
    focused: !i,
    mouse_reporting: false,
    sgr_pixel_mouse: false,
    alternate_screen_active: false,
    pixel_width: 0,
    pixel_height: 0,
  }))
  const surface: PaneSurfaceFrame = {
    boot_id: 'boot',
    projection_revision: 1,
    surface_revision: 1,
    frame,
    panes,
    splits: [],
    popup: null,
  }
  const snapshot: ClientShellSnapshot = {
    boot_id: 'boot',
    revision: 1,
    focused_workspace_id: 'space',
    focused_tab_id: 'window',
    focused_pane_id: 'a',
    tabs: [{ tab_id: 'window', workspace_id: 'space', focused: true }],
    panes: [
      {
        pane_id: 'a',
        tab_id: 'window',
        workspace_id: 'space',
        focused: true,
        right_click_passthrough: false,
        cwd: '/one',
        label: 'Left',
      },
      {
        pane_id: 'b',
        tab_id: 'window',
        workspace_id: 'space',
        focused: false,
        right_click_passthrough: false,
        cwd: 'not/absolute',
        label: 'Right',
      },
      {
        pane_id: 'hidden',
        tab_id: 'other-window',
        workspace_id: 'space',
        focused: false,
        right_click_passthrough: false,
        cwd: '/hidden',
      },
    ],
    agents: [],
  }
  return { surface, snapshot }
}

test('native snapshot scan reads pane inner rectangles and their OSC 8 targets only', () => {
  const { surface, snapshot } = nativeFrame()
  const panes = windowContent(surface, snapshot, 'window')
  assert.equal(panes.length, 2)
  assert.deepEqual(panes[0], {
    id: 'a',
    name: 'Left',
    cwd: '/one',
    columns: 29,
    lines: ['./left.txt', 'Open'],
    links: [{ label: 'Open', url: 'https://example.test/original' }],
  })
  assert.equal(panes[1]!.cwd, undefined)
  assert(!JSON.stringify(panes).includes('/outside.txt'))
  assert(!JSON.stringify(panes).includes('/hidden'))
  for (let y = 1; y <= 2; y++)
    for (let x = 1; x <= 29; x++) surface.frame.cells[y * 64 + x]!.modifier = 128
  const concealed = windowContent(surface, snapshot, 'window')[0]!
  assert.deepEqual(concealed.lines, ['', ''])
  assert.deepEqual(concealed.links, [])
})

test('native popup scan does not reveal underlying pane content or inherit its cwd', () => {
  const { surface, snapshot } = nativeFrame()
  surface.frame.height = 10
  surface.frame.cells.push(
    ...Array.from({ length: 64 * 7 }, () => ({
      symbol: ' ',
      fg: 0,
      bg: 0,
      modifier: 0,
      skip: false,
      hyperlink: null,
    })),
  )
  surface.popup = {
    terminal_id: 'popup',
    title: 'Choose file',
    width: { Cells: 20 },
    height: { Cells: 1 },
    frame: {
      width: 20,
      height: 1,
      cells: Array.from({ length: 20 }, (_, i) => ({
        symbol: '/tmp/popup.txt'[i] || ' ',
        fg: 0,
        bg: 0,
        modifier: 0,
        skip: false,
        hyperlink: null,
      })),
      cursor: null,
      hyperlinks: [],
      graphics: Buffer.alloc(0),
    },
    mouse_reporting: false,
    sgr_pixel_mouse: false,
    pixel_width: 0,
    pixel_height: 0,
  }
  const panes = windowContent(surface, snapshot, 'window')
  assert.equal(panes.length, 1)
  assert.equal(panes[0]!.id, 'popup')
  assert.equal(panes[0]!.cwd, undefined)
  assert(!JSON.stringify(panes).includes('left.txt'))
})

test('a scrolled pane reads exactly its painted rows, keeps OSC 8 and leaves its scrollbar out', () => {
  const { surface, snapshot } = nativeFrame()
  const left = surface.panes[0]!
  left.scroll = { max_offset_from_bottom: 90, offset_from_bottom: 25, viewport_rows: 2 }
  left.scrollbar_rect = {
    x: left.inner_rect.x + left.inner_rect.width - 1,
    y: 1,
    width: 1,
    height: 2,
  }
  for (const y of [1, 2]) surface.frame.cells[y * 64 + left.inner_rect.x + 28]!.symbol = '▐'
  const panes = windowContent(surface, snapshot, 'window')
  assert.deepEqual(panes[0]!.lines, ['./left.txt', 'Open'])
  assert.deepEqual(panes[0]!.links, [{ label: 'Open', url: 'https://example.test/original' }])
  assert(!panes[0]!.lines.join('').includes('▐'))
})

test('concealed cells read as blanks and leave the rest of their pane intact', () => {
  const { surface, snapshot } = nativeFrame()
  surface.frame.cells[65]!.modifier = 128
  const panes = windowContent(surface, snapshot, 'window')
  assert.equal(panes[0]!.lines[0], ' /left.txt')
  assert.equal(panes[1]!.lines[0], './right.txt')
})

test('native content paths prefer the foreground process directory and validate shell fallback', () => {
  const { surface, snapshot } = nativeFrame(),
    metadata = snapshot.panes[0]!
  metadata.foreground_cwd = '/agent/work'
  assert.equal(windowContent(surface, snapshot, 'window')[0]!.cwd, '/agent/work')
  metadata.foreground_cwd = 'relative'
  assert.equal(windowContent(surface, snapshot, 'window')[0]!.cwd, '/one')
  metadata.foreground_cwd = '/bad\npath'
  metadata.cwd = null
  assert.equal(windowContent(surface, snapshot, 'window')[0]!.cwd, undefined)
})

test('color runs retain filename punctuation, join at pane edges and reject concealed hints', () => {
  const { surface, snapshot } = nativeFrame()
  const first = 'docs/视频（最终）(一).mp',
    last = '4'
  const width = cellWidth(first),
    height = 3
  surface.frame = {
    width,
    height,
    cursor: null,
    hyperlinks: [],
    graphics: Buffer.alloc(0),
    cells: Array.from({ length: width * height }, () => ({
      symbol: ' ',
      fg: 0,
      bg: 0,
      modifier: 0,
      skip: false,
      hyperlink: null,
    })),
  }
  surface.panes = [
    {
      ...surface.panes[0]!,
      rect: { x: 0, y: 0, width, height },
      inner_rect: { x: 0, y: 0, width, height },
    },
  ]
  snapshot.panes = [snapshot.panes[0]!]
  const put = (row: number, offset: number, text: string, fg: number) => {
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(
      text,
    )) {
      const cell = surface.frame.cells[row * width + offset]!
      Object.assign(cell, { symbol: segment, fg })
      const size = cellWidth(segment)
      // Native herdr can leave continuation cells as unmarked padding.
      for (let i = 1; i < size; i++) surface.frame.cells[row * width + offset + i]!.symbol = ' '
      offset += size
    }
  }
  put(0, 0, first, 0x0200aa55)
  put(1, 2, last, 0x0200aa55)
  put(1, 3, ')', 0)
  put(2, 0, 'docs/real name(1).mp4', 0x0200aa55)
  const [pane] = windowContent(surface, snapshot, 'window')
  assert(pane!.coloredText?.includes(first + last))
  assert(
    pane!.coloredText?.includes(first),
    'a joined hint does not replace its original exact run',
  )
  const paths = contentCandidates([pane!], cellWidth).panes[0]!.items.flatMap((item) =>
    item.kind === 'file' ? [item.path] : [],
  )
  assert(paths.includes('/one/' + first + last))
  assert(paths.includes('/one/docs/real name(1).mp4'))
  surface.frame.cells[0]!.modifier = 128
  assert(!windowContent(surface, snapshot, 'window')[0]!.coloredText?.includes(first + last))
})

test('same-color edge paths can span many physical rows without losing exact fragments', () => {
  const { surface, snapshot } = nativeFrame()
  const width = 16,
    text = `docs/${'part'.repeat(29)}.mp4`,
    rows = text.match(/.{1,16}/gu)!
  assert(rows.length > 5)
  surface.frame = {
    width,
    height: rows.length,
    cursor: null,
    hyperlinks: [],
    graphics: Buffer.alloc(0),
    cells: rows.flatMap((row) =>
      Array.from({ length: width }, (_, x) => ({
        symbol: row[x] || ' ',
        fg: row[x] ? 0x0200aa55 : 0,
        bg: 0,
        modifier: 0,
        skip: false,
        hyperlink: null,
      })),
    ),
  }
  surface.panes = [
    {
      ...surface.panes[0]!,
      rect: { x: 0, y: 0, width, height: rows.length },
      inner_rect: { x: 0, y: 0, width, height: rows.length },
    },
  ]
  snapshot.panes = [snapshot.panes[0]!]
  const [pane] = windowContent(surface, snapshot, 'window')
  assert(pane!.coloredText?.includes(text))
  assert(pane!.coloredText?.includes(rows[0]!))
  assert(
    contentCandidates([pane!], cellWidth).panes[0]!.items.some(
      (item) => item.kind === 'file' && item.path === '/one/' + text,
    ),
  )
})
