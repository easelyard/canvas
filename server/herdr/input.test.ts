import { setImmediate as tick, setTimeout as sleep } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { HerdrInputRouter, wordBounds } from './input.ts'
import { VtInputParser } from './vt-parser.ts'
import type { ScreenSelection } from './screen.ts'
import { popupInnerRect } from './screen.ts'
import {
  encodeClientMessage,
  type ClientMessage,
  type ClientPaneInputEvent,
  type ClientShellSnapshot,
  type FrameData,
  type PaneSurfaceFrame,
  type PaneSurfacePane,
} from './wire.ts'
import { pressedKey, terminalShortcut } from '../../web/src/utils/terminal/terminal-input.ts'

type Parsed = Parameters<ConstructorParameters<typeof VtInputParser>[0]>[0]
const mouse = (code: number, column: number, row: number, up = false) =>
  `\x1b[<${code};${column + 1};${row + 1}${up ? 'm' : 'M'}`
function parse(...chunks: Array<string | Buffer>) {
  const events: Parsed[] = [],
    errors: Error[] = []
  const parser = new VtInputParser(
    (value) => events.push(value),
    (error) => errors.push(error),
  )
  for (const chunk of chunks) parser.write(chunk)
  parser.flushEscape()
  parser[Symbol.dispose]()
  assert.deepEqual(errors, [])
  return events
}
function events(values: Parsed[]) {
  return values.flatMap((value) => ('event' in value ? [value.event] : []))
}
function keyShape(value: ClientPaneInputEvent) {
  assert.ok('Key' in value)
  return { code: value.Key.code, modifiers: value.Key.modifiers }
}
const mice = (values: ClientPaneInputEvent[]) =>
  values.map((event) => {
    assert.ok('Mouse' in event)
    return event.Mouse
  })
function frame(width: number, height: number): FrameData {
  return {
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
}
function fixture(t: TestContext) {
  const panes: PaneSurfacePane[] = ['a', 'b'].map((pane_id, index) => ({
    pane_id,
    content_revision: 7,
    rect: { x: index * 20, y: 0, width: 20, height: 12 },
    inner_rect: { x: index * 20 + 1, y: 1, width: 17, height: 10 },
    scrollbar_rect: { x: index * 20 + 18, y: 1, width: 1, height: 10 },
    scroll: { offset_from_bottom: 10, max_offset_from_bottom: 100, viewport_rows: 10 },
    focused: index === 0,
    mouse_reporting: false,
    sgr_pixel_mouse: false,
    alternate_screen_active: false,
    pixel_width: 170,
    pixel_height: 200,
  }))
  const surface: PaneSurfaceFrame = {
    boot_id: 'boot',
    projection_revision: 3,
    surface_revision: 5,
    frame: frame(40, 12),
    panes,
    splits: [
      {
        direction: 'Horizontal',
        pos: 20,
        area: { x: 0, y: 0, width: 40, height: 12 },
        hit_rect: { x: 19, y: 0, width: 2, height: 12 },
        path: [],
      },
    ],
    popup: null,
  }
  const snapshot: ClientShellSnapshot = {
    boot_id: 'boot',
    revision: 5,
    focused_workspace_id: 'w',
    focused_tab_id: 't',
    focused_pane_id: 'a',
    tabs: [{ tab_id: 't', workspace_id: 'w', focused: true }],
    panes: panes.map((pane) => ({
      pane_id: pane.pane_id,
      tab_id: 't',
      workspace_id: 'w',
      focused: pane.focused,
      right_click_passthrough: false,
    })),
    agents: [],
  }
  const state = {
    panes,
    surface,
    snapshot,
    messages: [] as ClientMessage[],
    requests: [] as Array<{ method: string; params: Record<string, unknown> }>,
    errors: [] as Error[],
    copied: [] as string[],
    selections: [] as Array<ScreenSelection | undefined>,
    /** How herdr answers a request. */
    handler: async (method: string): Promise<unknown> =>
      method === 'pane.selection.read' ? { text: 'selected', pane_id: 'a' } : {},
  }
  const router = new HerdrInputRouter({
    tabId: 't',
    getSurface: () => state.surface,
    getSnapshot: () => state.snapshot,
    send: (message) => {
      encodeClientMessage(message)
      state.messages.push(message)
    },
    request: async (method, params) => {
      state.requests.push({ method, params })
      return state.handler(method)
    },
    onCopy: (value) => state.copied.push(value),
    onSelection: (value) => state.selections.push(value),
    onError: (value) => state.errors.push(value),
  })
  t.after(() => router[Symbol.dispose]())
  const inputs = () =>
    state.messages.flatMap((message) =>
      typeof message !== 'string' && 'ClientShellPaneInput' in message
        ? [message.ClientShellPaneInput]
        : [],
    )
  const events = () => inputs().flatMap((input) => input.events)
  return Object.assign(state, {
    router,
    inputs,
    events,
    mice: () => mice(events()),
    /** Writes browser input and waits for everything it causes. */
    async send(data: string) {
      router.write(data)
      await router.drain()
    },
  })
}

test('native input parses fragmented Unicode, controls, escape and bracketed paste once', () => {
  const text = Buffer.from('中😀')
  const parsed = parse(
    'aA\x00\x03\r\n\t\x7f',
    text.subarray(0, 2),
    text.subarray(2, 5),
    text.subarray(5),
    '\x1bb',
    '\x1b[20',
    '0~a\n\x1b[A中',
    '\x1b[20',
    '1~',
    '\x1b',
  )
  const input = events(parsed)
  assert.deepEqual(input.slice(0, 8).map(keyShape), [
    { code: { Char: 'a' }, modifiers: 0 },
    { code: { Char: 'A' }, modifiers: 1 },
    { code: { Char: ' ' }, modifiers: 2 },
    { code: { Char: 'c' }, modifiers: 2 },
    { code: 'Enter', modifiers: 0 },
    { code: { Char: 'j' }, modifiers: 2 },
    { code: 'Tab', modifiers: 0 },
    { code: 'Backspace', modifiers: 0 },
  ])
  assert.deepEqual(input.slice(8, 10), [{ TextCommit: '中' }, { TextCommit: '😀' }])
  assert.deepEqual(keyShape(input[10]!), { code: { Char: 'b' }, modifiers: 4 })
  assert.deepEqual(input[11], { Paste: 'a\n\x1b[A中' })
  assert.deepEqual(keyShape(input[12]!), { code: 'Esc', modifiers: 0 })
})

test('named and layout keys keep their modifiers from the browser to the native event', () => {
  const names = [
    ['ArrowUp', 'Up'],
    ['End', 'End'],
    ['PageDown', 'PageDown'],
    ['Delete', 'Delete'],
    ['F1', { F: 1 }],
    ['F12', { F: 12 }],
    ['Enter', 'Enter'],
    ['Backspace', 'Backspace'],
    ['Escape', 'Esc'],
    ['$', { Char: '$' }],
    ['中', { Char: '中' }],
    ['😀', { Char: '😀' }],
  ] as const
  for (const mask of [2, 4, 8, 15]) {
    const [shift, alt, ctrl, meta] = [1, 2, 4, 8].map((bit) => !!(mask & bit))
    const modifiers = (shift ? 1 : 0) | (ctrl ? 2 : 0) | (alt ? 4 : 0) | (meta ? 8 : 0)
    for (const [key, code] of names) {
      const physical = { shiftKey: shift, altKey: alt, ctrlKey: ctrl, metaKey: meta }
      // A chord is one event however its bytes arrive.
      const bytes = Buffer.from(terminalShortcut({ key, ...physical }, {}, 'Linux'))
      assert.deepEqual(
        events(parse(bytes.subarray(0, 3), bytes.subarray(3))).map(keyShape),
        [{ code, modifiers }],
        `${key}/${mask}`,
      )
    }
  }
  assert.deepEqual(events(parse(pressedKey('Tab', { shift: true }))).map(keyShape), [
    { code: 'BackTab', modifiers: 1 },
  ])
  // Forms only a terminal in front of the browser sends.
  assert.deepEqual(events(parse('\x1b[1A', '\x1bOp', '\x1bOM')).map(keyShape), [
    { code: 'Up', modifiers: 0 },
    { code: { Char: '0' }, modifiers: 0 },
    { code: 'Enter', modifiers: 0 },
  ])
})

test('CSI-u and modifyOtherKeys retain modifiers; terminal responses and invalid scalars are ignored', () => {
  const input = parse(
    '\x1b[99;6u',
    '\x1b[27;3;120~',
    '\x1b[8;5u',
    '\x1b[55296u',
    '\x1b[27;1;55296~',
    '\x1b]52;c;abc\x07',
    '\x1bPquery\x1b\\',
    '\x1b[?1;2c',
    '\x1b[0n',
  )
  assert.deepEqual(events(input).map(keyShape), [
    { code: { Char: 'c' }, modifiers: 3 },
    { code: { Char: 'x' }, modifiers: 4 },
    { code: 'Backspace', modifiers: 2 },
  ])
  for (const event of events(parse(Buffer.from([27, 0xe0, 0x80, 0x80]))))
    assert.doesNotThrow(() =>
      encodeClientMessage({ ClientShellPaneInput: { pane_id: 'a', events: [event] } }),
    )
})

test('SGR and byte-oriented X10 mouse parsing survives fragmentation and high coordinates', () => {
  assert.deepEqual(
    parse(
      '\x1b[<20;',
      '10;12M',
      '\x1b[<0;10;12m',
      '\x1b[I\x1b[O',
      Buffer.from([27, 91, 77, 32, 200]),
      Buffer.from([100]),
    ),
    [
      { mouse: { kind: { Down: 'Left' }, column: 9, row: 11, modifiers: 3 } },
      { mouse: { kind: { Up: 'Left' }, column: 9, row: 11, modifiers: 0 } },
      { focus: true },
      { focus: false },
      { mouse: { kind: { Down: 'Left' }, column: 167, row: 67, modifiers: 0 } },
    ],
  )
  assert.deepEqual(parse(mouse(67, 2, 3), mouse(35, 4, 5), mouse(3, 4, 5)), [
    { mouse: { kind: 'ScrollRight', column: 2, row: 3, modifiers: 0 } },
    { mouse: { kind: 'Moved', column: 4, row: 5, modifiers: 0 } },
    { mouse: { kind: 'Release', column: 4, row: 5, modifiers: 0 } },
  ])
})

test('hover preserves selection and focus while reaching only the hovered mouse-reporting pane', async (t) => {
  const f = fixture(t)
  f.panes[1]!.mouse_reporting = true
  await f.send(mouse(0, 3, 3) + mouse(32, 8, 3) + mouse(0, 8, 3, true))
  const selected = f.selections.at(-1),
    requests = f.requests.length
  assert(selected, 'native selection remains highlighted after the drag')
  await f.send(mouse(35, 25, 4))
  assert.equal(f.requests.length, requests, 'hover never requests pane focus or scrolling')
  assert.equal(f.selections.at(-1), selected, 'hover cannot clear the existing selection')
  assert.deepEqual(f.inputs().at(-1), {
    pane_id: 'b',
    events: [
      {
        Mouse: {
          kind: 'Moved',
          position: { Cell: { column: 4, row: 3 } },
          geometry: null,
          modifiers: 0,
          lines: 3,
        },
      },
    ],
  })
  const count = f.messages.length
  await f.send(mouse(35, 3, 3))
  assert.equal(f.messages.length, count, 'ordinary shell panes do not receive hover input')
})

test('standalone escape is emitted after its delay and disposal cancels pending escape', async () => {
  const values: Parsed[] = [],
    parser = new VtInputParser(
      (value) => values.push(value),
      (error) => {
        throw error
      },
      5,
    )
  parser.write('\x1b')
  await sleep(15)
  assert.deepEqual(events(values).map(keyShape), [{ code: 'Esc', modifiers: 0 }])
  parser.write('\x1b')
  parser[Symbol.dispose]()
  await sleep(15)
  assert.equal(values.length, 1)
})

test('input batches plain typing while retaining endpoint and focus ordering', async (t) => {
  const f = fixture(t)
  await f.send('x'.repeat(1025))
  assert.equal(f.inputs().length, 9)
  assert.equal(f.events().length, 1025)
  f.messages.length = 0
  await f.send(mouse(0, 22, 2) + 'hello' + mouse(0, 2, 2) + 'world')
  assert.deepEqual(
    f.requests.map((request) => [request.method, request.params.pane_id]),
    [
      ['pane.focus', 'b'],
      ['pane.focus', 'a'],
    ],
  )
  assert.deepEqual(
    f.inputs().map((input) => [input.pane_id, input.events.length]),
    [
      ['b', 5],
      ['a', 5],
    ],
  )
  assert.deepEqual(f.errors, [])
})

test('click then type is bound immediately but held until native focus succeeds', async (t) => {
  const f = fixture(t),
    focus = Promise.withResolvers<unknown>()
  f.handler = async (method) => (method === 'pane.focus' ? focus.promise : {})
  f.router.write(mouse(0, 22, 2))
  await tick()
  f.router.write('typed')
  await tick()
  assert.equal(f.inputs().length, 0)
  focus.resolve({})
  await f.router.drain()
  assert.deepEqual(
    f.inputs().map((input) => input.pane_id),
    ['b'],
  )
  f.snapshot = { ...f.snapshot, revision: 6, focused_pane_id: 'b' }
  f.router.refresh()
  await f.send('!')
  assert.equal(f.inputs().at(-1)!.pane_id, 'b')
})

test('failed focus drops already queued input without misrouting it to the old pane', async (t) => {
  const f = fixture(t),
    focus = Promise.withResolvers<unknown>()
  f.handler = async () => focus.promise
  f.router.write(mouse(0, 22, 2) + 'never')
  await tick()
  focus.reject(new Error('focus failed'))
  await f.router.drain()
  assert.equal(f.inputs().length, 0)
  assert.match(f.errors[0]!.message, /focus failed/)
  await f.send('old')
  assert.equal(f.inputs()[0]!.pane_id, 'a')
})

test('pending input cannot cross tab, boot, removed-pane or popup boundaries', async (t) => {
  for (const change of ['tab', 'boot', 'pane', 'popup']) {
    const f = fixture(t),
      focus = Promise.withResolvers<unknown>()
    f.handler = async () => focus.promise
    f.router.write(mouse(0, 22, 2) + 'never')
    await tick()
    if (change === 'tab') f.snapshot = { ...f.snapshot, focused_tab_id: 'other' }
    if (change === 'boot') f.snapshot = { ...f.snapshot, boot_id: 'new' }
    if (change === 'pane')
      f.snapshot = { ...f.snapshot, panes: f.snapshot.panes.filter((pane) => pane.pane_id !== 'b') }
    if (change === 'popup')
      f.surface = {
        ...f.surface,
        popup: {
          terminal_id: 'pop',
          title: '',
          frame: frame(10, 5),
          width: null,
          height: null,
          mouse_reporting: false,
          sgr_pixel_mouse: false,
          pixel_width: 100,
          pixel_height: 100,
        },
      }
    f.router.refresh()
    focus.resolve({})
    await f.router.drain()
    assert.equal(f.inputs().length, 0, change)
  }
})

test('application mouse coordinates are pane-local and captured through cross-pane drag and release', async (t) => {
  const f = fixture(t)
  f.panes[1]!.mouse_reporting = true
  // A plain left drag, then a right one with every modifier: herdr's own menu never takes it.
  for (const [code, button, modifiers] of [
    [0, 'Left', 0],
    [30, 'Right', 7],
  ] as const) {
    f.messages.length = 0
    await f.send(mouse(code, 23, 3) + mouse(code + 32, 0, 11) + mouse(code, 0, 11, true))
    assert(f.inputs().every((input) => input.pane_id === 'b'))
    assert.deepEqual(
      f.mice().map((event) => [event.kind, event.modifiers, event.position]),
      [
        [{ Down: button }, modifiers, { Cell: { column: 2, row: 2 } }],
        [{ Drag: button }, modifiers, { Cell: { column: 0, row: 9 } }],
        [{ Up: button }, modifiers, { Cell: { column: 0, row: 9 } }],
      ],
    )
  }
})

test('losing focus releases held native mouse before focus notification', async (t) => {
  const f = fixture(t)
  f.panes[0]!.mouse_reporting = true
  await f.send(mouse(0, 3, 3) + '\x1b[O')
  assert.deepEqual(
    f.mice().map((event) => event.kind),
    [{ Down: 'Left' }, { Up: 'Left' }],
  )
  assert.deepEqual(f.messages.at(-1), { ClientShellFocus: { focused: false } })
  await f.send(mouse(32, 4, 4) + mouse(0, 4, 4, true))
  assert.equal(f.messages.length, 2)
})

test('native history wheel coalesces offsets; application and alternate-screen wheel stay native', async (t) => {
  const f = fixture(t)
  await f.send(mouse(64, 3, 3).repeat(5))
  assert.deepEqual(f.requests, [
    { method: 'pane.scroll', params: { pane_id: 'a', offset_from_bottom: 25 } },
  ])
  f.panes[0]!.mouse_reporting = true
  f.router.write(mouse(65, 3, 3))
  f.panes[1]!.alternate_screen_active = true
  await f.send(mouse(64, 23, 3))
  assert.deepEqual(
    f.mice().map((event) => event.kind),
    ['ScrollDown', 'ScrollUp'],
  )
  await f.send('x')
  assert.equal(f.inputs().at(-1)?.pane_id, 'a', 'scrolling over b leaves typing in a')
})

test('history scrolling respects typing barriers and fresh external offsets', async (t) => {
  const f = fixture(t)
  await f.send(mouse(64, 3, 3) + 'x' + mouse(64, 3, 3))
  assert.equal(f.requests.length, 2)
  assert.deepEqual(
    f.requests.map((request) => request.params.offset_from_bottom),
    [13, 13],
  )
  f.panes[0] = {
    ...f.panes[0]!,
    content_revision: 8,
    scroll: { offset_from_bottom: 40, max_offset_from_bottom: 100, viewport_rows: 10 },
  }
  f.router.refresh()
  await f.send(mouse(65, 3, 3))
  assert.equal(f.requests.at(-1)!.params.offset_from_bottom, 37)
})

test('scrollbar track clicks and thumb dragging use native history with clamping', async (t) => {
  const f = fixture(t)
  await f.send(mouse(0, 18, 1))
  assert.equal(f.requests[0]!.params.offset_from_bottom, 100)
  f.panes[0]!.scroll!.offset_from_bottom = 0
  f.router.refresh()
  await f.send(mouse(0, 18, 10) + mouse(32, 18, 0) + mouse(0, 18, 0, true))
  assert.equal(f.requests.at(-1)!.params.offset_from_bottom, 100)
  assert.equal(f.inputs().length, 0)
})

test('split dragging sends the final bounded ratio of the current geometry, or nothing', async (t) => {
  const f = fixture(t)
  await f.send(mouse(0, 20, 3) + mouse(32, 0, 3) + mouse(32, 39, 3) + mouse(0, 39, 3, true))
  const request = (ratio: number) => ({
    method: 'layout.set_split_ratio',
    params: { tab_id: 't', path: [], ratio },
  })
  assert.deepEqual(f.requests, [request(0.9)])

  f.router.write(mouse(0, 20, 3))
  f.surface = {
    ...f.surface,
    frame: frame(80, 12),
    splits: [{ ...f.surface.splits[0]!, area: { x: 0, y: 0, width: 80, height: 12 } }],
  }
  f.router.refresh()
  await f.send(mouse(32, 39, 3) + mouse(0, 39, 3, true))
  assert.deepEqual(f.requests.at(-1), request(39 / 80))

  f.router.write(mouse(0, 20, 3) + mouse(32, 1, 3))
  f.surface = { ...f.surface, splits: [] }
  f.router.refresh()
  await f.router.drain()
  assert.equal(f.requests.length, 2, 'a split that is gone is not resized')
})

test('ordinary shell drag selection highlights viewport cells and copies absolute native history rows', async (t) => {
  const f = fixture(t)
  await f.send(mouse(0, 3, 2) + mouse(32, 7, 3) + mouse(0, 7, 3, true))
  assert.deepEqual(f.selections.at(-1), {
    pane_id: 'a',
    anchor: { row: 1, col: 2 },
    cursor: { row: 2, col: 6 },
  })
  assert.deepEqual(f.requests, [
    {
      method: 'pane.selection.read',
      params: {
        pane_id: 'a',
        anchor: { row: 91, col: 2 },
        cursor: { row: 92, col: 6 },
        content_revision: 7,
      },
    },
  ])
  assert.deepEqual(f.copied, ['selected'])
  assert.equal(f.inputs().length, 0)
})

test('selection refresh and newer input invalidate late copy replies', async (t) => {
  for (const change of ['key', 'content', 'scroll', 'geometry', 'dispose']) {
    const f = fixture(t),
      read = Promise.withResolvers<unknown>()
    f.handler = async () => read.promise
    f.router.write(mouse(0, 2, 2) + mouse(32, 7, 2) + mouse(0, 7, 2, true))
    await tick()
    if (change === 'key') f.router.write('x')
    if (change === 'content') f.panes[0] = { ...f.panes[0]!, content_revision: 8 }
    if (change === 'scroll')
      f.panes[0] = { ...f.panes[0]!, scroll: { ...f.panes[0]!.scroll!, offset_from_bottom: 50 } }
    if (change === 'geometry')
      f.panes[0] = { ...f.panes[0]!, inner_rect: { ...f.panes[0]!.inner_rect, width: 16 } }
    if (change === 'dispose') f.router[Symbol.dispose]()
    else f.router.refresh()
    read.resolve({ text: 'stale' })
    await f.router.drain()
    assert.deepEqual(f.copied, [], change)
    assert.equal(f.selections.at(-1), undefined, change)
  }
})

test('double click selects complete words and drag expands by words before copying once', async (t) => {
  const f = fixture(t)
  const row = 2 * f.surface.frame.width + 1
  for (const [column, symbol] of [...'one two three'].entries())
    f.surface.frame.cells[row + column]!.symbol = symbol
  await f.send(
    mouse(0, 6, 2) +
      mouse(0, 6, 2, true) +
      mouse(0, 6, 2) +
      mouse(32, 11, 2) +
      mouse(0, 11, 2, true),
  )
  assert.deepEqual(f.selections.at(-1), {
    pane_id: 'a',
    anchor: { row: 1, col: 4 },
    cursor: { row: 1, col: 12 },
  })
  assert.equal(f.requests.length, 1)
  assert.deepEqual(f.requests[0]!.params.anchor, { row: 91, col: 4 })
  assert.deepEqual(f.requests[0]!.params.cursor, { row: 91, col: 12 })
  assert.deepEqual(f.copied, ['selected'])
})

test('word boundaries preserve URL punctuation, quoted paths and wide graphemes', () => {
  assert.deepEqual(wordBounds('abc def', 5), [4, 6])
  assert.equal(wordBounds('abc def', 3), undefined)
  const url = 'https://x.test/a_(b)?q=1'
  assert.deepEqual(wordBounds(`(${url}).`, 12), [1, url.length])
  assert.deepEqual(wordBounds('"/tmp/my file.txt"', 9), [1, 16])
  assert.deepEqual(wordBounds('中😀文 test', 3), [0, 5])
  assert.deepEqual(wordBounds('e\u0301clair end', 2), [0, 5])
})

test('copy shortcut reuses retained selection; application copy keys pass through without selection', async (t) => {
  const f = fixture(t)
  await f.send(mouse(0, 2, 2) + mouse(32, 7, 2) + mouse(0, 7, 2, true))
  await f.send('\x1b[99;6u')
  assert.equal(f.copied.length, 2)
  assert.equal(f.inputs().length, 0)
  await f.send('x\x1b[99;6u')
  assert.equal(f.events().length, 2)
})

test('after copy-on-select, Ctrl+C still reaches the program like the native client default', async (t) => {
  const f = fixture(t)
  await f.send(mouse(0, 2, 2) + mouse(32, 7, 2) + mouse(0, 7, 2, true))
  assert.deepEqual(f.copied, ['selected'])
  await f.send('\x03')
  assert.deepEqual(f.events().map(keyShape), [{ code: { Char: 'c' }, modifiers: 2 }])
  assert.equal(f.selections.at(-1), undefined)
  assert.deepEqual(f.copied, ['selected'])
})

test('popup input is isolated from underlying panes and captured mouse stays popup-local', async (t) => {
  const f = fixture(t)
  f.surface = {
    ...f.surface,
    popup: {
      terminal_id: 'pop',
      title: '',
      frame: frame(10, 4),
      width: null,
      height: null,
      mouse_reporting: true,
      sgr_pixel_mouse: false,
      pixel_width: 100,
      pixel_height: 80,
    },
  }
  const rect = popupInnerRect(f.surface)!
  await f.send(
    'hello' + mouse(0, 2, 2) + mouse(0, rect.x + 2, rect.y + 1) + mouse(32, 39, 11) + '\x1b[O',
  )
  assert.equal(f.inputs().length, 0)
  assert.equal(f.requests.length, 0)
  const inputs = f.messages.flatMap((message) =>
    typeof message !== 'string' && 'ClientShellPopupInput' in message
      ? message.ClientShellPopupInput.events
      : [],
  )
  assert.equal(inputs.length, 8)
  assert.deepEqual(
    mice(inputs.slice(5)).map((event) => [event.kind, event.position]),
    [
      [{ Down: 'Left' }, { Cell: { column: 2, row: 1 } }],
      [{ Drag: 'Left' }, { Cell: { column: 9, row: 3 } }],
      [{ Up: 'Left' }, { Cell: { column: 9, row: 3 } }],
    ],
  )
})

test('oversized paste is rejected through its end marker without leaking text into shell input', () => {
  const values: Parsed[] = [],
    errors: Error[] = [],
    parser = new VtInputParser(
      (value) => values.push(value),
      (error) => errors.push(error),
    )
  parser.write('\x1b[200~')
  parser.write('x'.repeat(1024 * 1024))
  parser.write('oversized\n')
  parser.write('must not type\r\x1b[20')
  parser.write('1~z')
  assert.equal(errors.length, 1)
  assert.match(errors[0]!.message, /Pasted text exceeds/)
  assert.deepEqual(events(values).map(keyShape), [{ code: { Char: 'z' }, modifiers: 0 }])
  parser[Symbol.dispose]()
  const exact = parse('\x1b[200~', 'x'.repeat(1024 * 1024), '\x1b[201~')
  assert.equal(events(exact).length, 1)
  assert.ok('Paste' in events(exact)[0]!)
  assert.equal((events(exact)[0] as { Paste: string }).Paste.length, 1024 * 1024)
})

test('oversized terminal replies remain ignored across fragmented terminators', async () => {
  const values: Parsed[] = [],
    errors: Error[] = [],
    parser = new VtInputParser(
      (value) => values.push(value),
      (error) => errors.push(error),
      1,
    )
  parser.write('\x1b]52;c;' + 'a'.repeat(1024 * 1024))
  parser.write('\x1b')
  await sleep(5)
  parser.write('\\z')
  assert.equal(errors.length, 1)
  assert.deepEqual(events(values).map(keyShape), [{ code: { Char: 'z' }, modifiers: 0 }])
  parser[Symbol.dispose]()
})

test('external resize clamps queued mouse and focus-loss release to the current pane size', async (t) => {
  const f = fixture(t),
    focus = Promise.withResolvers<unknown>()
  f.panes[1]!.mouse_reporting = true
  f.handler = async () => focus.promise
  f.router.write(mouse(0, 37, 10))
  await tick()
  f.panes[1] = { ...f.panes[1]!, inner_rect: { x: 21, y: 1, width: 5, height: 4 } }
  f.router.refresh()
  f.router.write('\x1b[O')
  focus.resolve({})
  await f.router.drain()
  assert.deepEqual(
    f.mice().map((event) => event.position),
    [{ Cell: { column: 4, row: 3 } }, { Cell: { column: 4, row: 3 } }],
  )
})

test('unrelated button release does not end an active application drag', async (t) => {
  const f = fixture(t)
  f.panes[0]!.mouse_reporting = true
  await f.send(mouse(0, 3, 3) + mouse(2, 4, 3, true) + mouse(32, 5, 3) + mouse(0, 5, 3, true))
  assert.deepEqual(
    f.mice().map((event) => event.kind),
    [{ Down: 'Left' }, { Drag: 'Left' }, { Up: 'Left' }],
  )
})

test('dragging beyond pane edge scrolls native history and keeps absolute selection endpoints', async (t) => {
  const f = fixture(t)
  await f.send(mouse(0, 4, 5) + mouse(32, 4, 0))
  assert.deepEqual(
    [...f.requests],
    [{ method: 'pane.scroll', params: { pane_id: 'a', offset_from_bottom: 13 } }],
  )
  f.panes[0] = { ...f.panes[0]!, scroll: { ...f.panes[0]!.scroll!, offset_from_bottom: 13 } }
  f.router.refresh()
  assert.deepEqual(f.selections.at(-1), {
    pane_id: 'a',
    anchor: { row: 7, col: 3 },
    cursor: { row: 0, col: 3 },
  })
  await f.send(mouse(0, 4, 0, true))
  const read = f.requests.find((request) => request.method === 'pane.selection.read')!
  assert.deepEqual(read.params.anchor, { row: 94, col: 3 })
  assert.deepEqual(read.params.cursor, { row: 87, col: 3 })
  assert.deepEqual(f.copied, ['selected'])
})

test('selection autoscroll ticks while held and stops on release, blur, disposal or returning inside', async (t) => {
  for (const stop of ['release', 'blur', 'dispose', 'inside']) {
    const f = fixture(t)
    await f.send(mouse(0, 4, 5) + mouse(32, 4, 0))
    await sleep(45)
    await f.router.drain()
    assert.ok(f.requests.filter((request) => request.method === 'pane.scroll').length >= 2, stop)
    if (stop === 'release') f.router.write(mouse(0, 4, 0, true))
    if (stop === 'blur') f.router.write('\x1b[O')
    if (stop === 'dispose') f.router[Symbol.dispose]()
    if (stop === 'inside') await f.send(mouse(32, 4, 4))
    const count = f.requests.filter((request) => request.method === 'pane.scroll').length
    await sleep(55)
    await f.router.drain()
    assert.equal(
      f.requests.filter((request) => request.method === 'pane.scroll').length,
      count,
      stop,
    )
  }
})

test('selection autoscroll stops at scroll bounds and never runs in alternate screen', async (t) => {
  for (const alternate of [false, true]) {
    const f = fixture(t)
    f.panes[0]!.alternate_screen_active = alternate
    f.panes[0]!.scroll!.offset_from_bottom = 99
    await f.send(mouse(0, 4, 5) + mouse(32, 4, 0))
    await sleep(45)
    await f.router.drain()
    assert.deepEqual(
      f.requests.map((request) => request.params.offset_from_bottom),
      alternate ? [] : [100],
    )
  }
})

test('blur cancels unsent selection scroll requests behind an in-flight focus operation', async (t) => {
  const f = fixture(t),
    focus = Promise.withResolvers<unknown>()
  f.handler = async (method) => (method === 'pane.focus' ? focus.promise : {})
  f.router.write(mouse(0, 24, 5) + mouse(32, 24, 0))
  await tick()
  f.router.write('\x1b[O')
  focus.resolve({})
  await f.router.drain()
  assert.deepEqual(
    f.requests.map((request) => request.method),
    ['pane.focus'],
  )
})
