import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  agentIndicator,
  canvasIndicators,
  connectionIndicator,
  connectionResources,
  windowVisualState,
} from './canvas-status.ts'
import type {
  Canvas,
  CanvasNode,
  ProgramStatus,
  Runtime,
  RuntimeResource,
  WindowResource,
} from '../../api/types.ts'

const window = (id: string, name: string, status: ProgramStatus): WindowResource => ({
  id,
  name,
  status,
  panes: [{ id: `${id}-pane`, name: '1', active: true, status }],
})

const resources: RuntimeResource[] = [
  {
    id: 'a',
    name: 'A',
    runtime: 'herdr',
    status: 'online',
    readAt: 0,
    spaces: [
      {
        id: 'space',
        name: 'Space',
        windows: [
          window('working', 'Working', 'working'),
          window('done', 'Done', 'done'),
          window('attention', 'Attention', 'attention'),
        ],
      },
    ],
  },
]
const terminal = (windowId: string, runtimeId = 'a'): CanvasNode => ({
  id: windowId,
  type: 'terminal',
  runtimeId,
  spaceId: 'old-space',
  windowId,
  x: 0,
  y: 0,
  width: 400,
  height: 300,
})
const canvas = (id: string, nodes: CanvasNode[]): Canvas => ({ id, name: id, nodes })

test('canvas indicators aggregate all linked windows regardless of spaces or duplicate cards', () => {
  const result = canvasIndicators(
    [
      canvas('done', [terminal('working'), terminal('done'), terminal('done')]),
      canvas('attention', [terminal('done'), terminal('attention')]),
    ],
    resources,
  )
  assert.deepEqual(result.overview, { count: 3, status: 'attention' })
  assert.deepEqual(result.done, { count: 3, status: 'done' })
  assert.deepEqual(result.attention, { count: 2, status: 'attention' })
})

test('empty canvases, nonterminal cards and unreported windows retain distinct meanings', () => {
  const note: CanvasNode = {
    id: 'n',
    type: 'note',
    title: 'Note',
    content: '',
    color: 'blue',
    x: 0,
    y: 0,
    width: 300,
    height: 200,
  }
  const result = canvasIndicators(
    [canvas('empty', []), canvas('notes', [note]), canvas('missing', [note, terminal('closed')])],
    [],
  )
  assert.deepEqual(result.overview, { count: 0, status: null })
  assert.deepEqual(result.empty, { count: 0, status: null })
  assert.deepEqual(result.notes, { count: 1, status: null })
  assert.deepEqual(result.missing, { count: 2, status: 'unknown' })
  const hidden = canvasIndicators(
    [canvas('notes', [note, terminal('closed')])],
    [],
    (node) => node.type !== 'note',
  )
  assert.deepEqual(hidden.notes, { count: 1, status: 'unknown' })
})

test('background or refreshing tabs keep their last native status without adding animation state', () => {
  const connection = resources[0]!,
    window = connection.spaces[0]!.windows[2]!
  assert.deepEqual(windowVisualState(connection, window, false), {
    status: 'attention',
    fresh: false,
  })
  assert.deepEqual(canvasIndicators([canvas('a', [terminal('attention')])], [connection]).a, {
    count: 1,
    status: 'attention',
  })
  for (const fresh of [true, false, true, false, true]) {
    assert.equal(
      windowVisualState(connection, { ...window, status: 'working' }, fresh).status,
      'working',
    )
  }
  assert.equal(windowVisualState(connection, { ...window, status: 'done' }, true).status, 'done')
})

test('retained offline snapshots cannot announce attention', () => {
  const connection = resources[0]!,
    window = connection.spaces[0]!.windows[2]!
  for (const [entry, fresh] of [
    [{ ...connection, status: 'offline' }, true],
    [{ ...connection, error: 'disconnected' }, true],
  ] as const) {
    assert.deepEqual(windowVisualState(entry, window, fresh), { status: 'unknown', fresh: false })
  }
  assert.deepEqual(windowVisualState(connection, undefined, true), {
    status: 'unknown',
    fresh: false,
  })
  assert.deepEqual(windowVisualState(undefined, window, true), { status: 'unknown', fresh: false })
  assert.deepEqual(windowVisualState(connection, { ...window, status: 'error' }, true), {
    status: 'unknown',
    fresh: true,
  })
})

test('an offline connection cannot override live work in another connection or leak status by window id', () => {
  const online = {
    ...resources[0]!,
    id: 'b',
    readAt: 0,
    spaces: [
      {
        id: 's',
        name: 'S',
        windows: [window('attention', 'Busy', 'working')],
      },
    ],
  }
  const mixed = [{ ...resources[0]!, status: 'offline', error: 'unavailable' }, online]
  const result = canvasIndicators(
    [canvas('both', [terminal('attention'), terminal('attention', 'b')])],
    mixed,
  )
  assert.deepEqual(result.both, { count: 2, status: 'working' })
  assert.equal(result.overview!.status, 'working')
})

test('online connections count every window across spaces; unavailable ones keep only their reason', () => {
  const connection: RuntimeResource = {
    ...resources[0]!,
    readAt: 0,
    spaces: [
      ...resources[0]!.spaces,
      { id: 'other', name: 'Other', windows: [window('idle', 'Idle', 'idle')] },
    ],
  }
  assert.deepEqual(connectionIndicator([connection], 'Connecting'), {
    indicator: { count: 4, status: 'attention' },
  })
  assert.deepEqual(
    connectionIndicator(
      [{ ...connection, spaces: [{ id: 'empty', name: 'Empty', windows: [] }] }],
      'Connecting',
    ),
    { indicator: { count: 0, status: null } },
  )
  assert.deepEqual(
    connectionIndicator(
      [{ ...connection, status: 'offline', error: 'Socket missing' }],
      'Connecting',
    ),
    { unavailable: 'Socket missing' },
  )
  assert.deepEqual(
    connectionIndicator([{ ...connection, error: 'Discovery failed' }], 'Connecting'),
    { unavailable: 'Discovery failed' },
    'retained live windows of a failing connection are not counted',
  )
  assert.deepEqual(connectionIndicator([{ ...connection, status: 'offline' }], 'Connecting'), {
    unavailable: 'Connecting',
  })
  assert.deepEqual(
    connectionIndicator([], 'Connecting'),
    { unavailable: 'Connecting' },
    'an undiscovered connection is still connecting',
  )
})

test('a connection summarizes each runtime it has, keyed by runtime id', () => {
  const runtimes: Runtime[] = [
    { id: 'runtime-core', connectionId: 'machine', name: 'Core', runtime: 'hc' },
    { id: 'runtime-tui', connectionId: 'machine', name: 'TUI', runtime: 'herdr' },
    { id: 'runtime-other', connectionId: 'elsewhere', name: 'Other', runtime: 'herdr' },
  ]
  const core: RuntimeResource = {
    ...resources[0]!,
    id: 'runtime-core',
    spaces: [{ id: 'core-space', name: 'Core', windows: [window('core', 'Core', 'done')] }],
  }
  const tui: RuntimeResource = { ...resources[0]!, id: 'runtime-tui', status: 'offline' }
  const listings = connectionResources('machine', runtimes, [tui, core])
  assert.deepEqual(
    listings.map((listing) => listing.id),
    ['runtime-core', 'runtime-tui'],
    'listings follow the runtime order, never the connection id',
  )
  assert.deepEqual(connectionIndicator(listings, 'Connecting'), {
    indicator: { count: 1, status: 'done' },
  })
  assert.deepEqual(connectionResources('runtime-core', runtimes, [core]), [])
  assert.deepEqual(
    connectionIndicator([{ ...tui, error: 'No socket' }], 'Connecting'),
    { unavailable: 'No socket' },
  )
  assert.deepEqual(connectionIndicator([], 'No runtimes'), { unavailable: 'No runtimes' })
})

test('agent indicators count agents and report their highest priority; no agents show nothing', () => {
  assert.equal(agentIndicator([]), undefined)
  assert.deepEqual(
    agentIndicator([{ status: 'idle' }, { status: 'done' }, { status: 'working' }]),
    { count: 3, status: 'done' },
  )
})

test('quieted terminals and canvases keep their counts but report nothing', () => {
  const masks = {
    window: (runtimeId: string, windowId: string) =>
      runtimeId === 'a' && windowId === 'attention',
    canvas: (canvasId: string) => canvasId === 'attention',
  }
  const result = canvasIndicators(
    [
      canvas('done', [terminal('working'), terminal('done')]),
      canvas('attention', [terminal('attention')]),
    ],
    resources,
    () => true,
    masks,
  )
  assert.deepEqual(result.overview, { count: 3, status: 'done' })
  assert.deepEqual(result.done, { count: 2, status: 'done' })
  assert.deepEqual(result.attention, { count: 1, status: 'unknown' })
  assert.deepEqual(connectionIndicator([resources[0]!], 'Connecting', masks.window), {
    indicator: { count: 3, status: 'done' },
  })
  assert.deepEqual(agentIndicator([{ status: 'done' }, { status: 'working' }], true), {
    count: 2,
    status: 'unknown',
  })
})
