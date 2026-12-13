import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  agentIndicator,
  canvasIndicators,
  connectionResources,
  connectionSummary,
  runtimeStatus,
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
    window: (runtimeId: string, windowId: string) => runtimeId === 'a' && windowId === 'attention',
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
  assert.deepEqual(agentIndicator([{ status: 'done' }, { status: 'working' }], true), {
    count: 2,
    status: 'unknown',
  })
})

const noMask = () => false
const runtimeOf = (id: string, connectionId = 'machine'): Runtime => ({
  id,
  connectionId,
  name: id,
  runtime: 'hc',
})
const listing = (id: string, rest: Partial<RuntimeResource> = {}): RuntimeResource => ({
  ...resources[0]!,
  id,
  name: id,
  spaces: [],
  ...rest,
})
const space = (id: string, ...windows: WindowResource[]) => ({ id, name: id, windows })

test('a connection without runtimes is unconfigured, and one without listings is connecting', () => {
  assert.deepEqual(connectionSummary('machine', [], [], noMask), {
    state: 'unconfigured',
    total: 0,
    online: 0,
    failed: 0,
    windows: 0,
    status: null,
  })
  assert.deepEqual(
    connectionSummary('machine', [runtimeOf('core'), runtimeOf('tui')], [], noMask),
    {
      state: 'connecting',
      total: 2,
      online: 0,
      failed: 0,
      windows: 0,
      status: null,
    },
  )
  assert.deepEqual(
    connectionSummary(
      'machine',
      [runtimeOf('other', 'elsewhere')],
      [listing('other', { status: 'offline', error: 'boom' })],
      noMask,
    ).state,
    'unconfigured',
    'another connection never lends its machines or failures',
  )
})

test('every runtime online is online, with every window counted and the highest status shown', () => {
  const core = listing('core', {
    status: 'online',
    spaces: [space('one', window('done', 'Done', 'done'), window('idle', 'Idle', 'idle'))],
  })
  const tui = listing('tui', {
    status: 'online',
    spaces: [space('two', window('working', 'Working', 'working'))],
  })
  assert.deepEqual(
    connectionSummary('machine', [runtimeOf('core'), runtimeOf('tui')], [tui, core], noMask),
    {
      state: 'online',
      total: 2,
      online: 2,
      failed: 0,
      windows: 3,
      status: 'done',
    },
  )
})

test('some runtimes online is partial, whether or not another failed', () => {
  const core = listing('core', {
    status: 'online',
    spaces: [space('one', window('done', 'Done', 'done'))],
  })
  const quiet = listing('tui', {
    status: 'offline',
    spaces: [space('two', window('live', 'Live', 'attention'))],
  })
  const runtimes = [runtimeOf('core'), runtimeOf('tui')]
  assert.deepEqual(connectionSummary('machine', runtimes, [core, quiet], noMask), {
    state: 'partial',
    total: 2,
    online: 1,
    failed: 0,
    windows: 2,
    status: 'done',
  })
  const failing = listing('tui', { status: 'offline', error: 'No socket', spaces: quiet.spaces })
  assert.deepEqual(connectionSummary('machine', runtimes, [core, failing], noMask), {
    state: 'partial',
    total: 2,
    online: 1,
    failed: 1,
    windows: 2,
    status: 'done',
    reason: 'No socket',
  })
})

test('no runtime online is failed with an error, else offline once every runtime is listed', () => {
  const core = listing('core', {
    status: 'offline',
    error: 'Core missing',
    spaces: [space('one', window('live', 'Live', 'done'))],
  })
  const tui = listing('tui', { status: 'offline', error: 'TUI missing' })
  assert.deepEqual(
    connectionSummary('machine', [runtimeOf('core'), runtimeOf('tui')], [core, tui], noMask),
    {
      state: 'failed',
      total: 2,
      online: 0,
      failed: 2,
      windows: 1,
      status: null,
      reason: 'Core missing',
    },
  )
  const offline = listing('tui', { status: 'offline' })
  assert.deepEqual(
    connectionSummary('machine', [runtimeOf('core'), runtimeOf('tui')], [core, offline], noMask),
    {
      state: 'failed',
      total: 2,
      online: 0,
      failed: 1,
      windows: 1,
      status: null,
      reason: 'Core missing',
    },
  )
  const quietCore = listing('core', { status: 'offline', spaces: core.spaces })
  assert.deepEqual(connectionSummary('machine', [runtimeOf('core')], [quietCore], noMask), {
    state: 'offline',
    total: 1,
    online: 0,
    failed: 0,
    windows: 1,
    status: null,
  })
})

test('an online listing with an error is a failure, never online', () => {
  const broken = listing('core', {
    status: 'online',
    error: 'probe failed',
    spaces: [space('one', window('attention', 'Attention', 'attention'))],
  })
  assert.deepEqual(connectionSummary('machine', [runtimeOf('core')], [broken], noMask), {
    state: 'failed',
    total: 1,
    online: 0,
    failed: 1,
    windows: 1,
    status: null,
    reason: 'probe failed',
  })
})

test('the mask quiets window status only, never machine health or the count', () => {
  const busy = listing('core', {
    status: 'online',
    spaces: [space('one', window('attention', 'Attention', 'attention'))],
  })
  const masked = (runtimeId: string, windowId: string) =>
    runtimeId === 'core' && windowId === 'attention'
  assert.deepEqual(connectionSummary('machine', [runtimeOf('core')], [busy], masked), {
    state: 'online',
    total: 1,
    online: 1,
    failed: 0,
    windows: 1,
    status: 'unknown',
  })
  const offline = listing('core', { status: 'offline', spaces: busy.spaces })
  assert.equal(
    connectionSummary('machine', [runtimeOf('core')], [offline], masked).state,
    'offline',
  )
})

test('an online runtime without windows reports an unknown aggregate, not none', () => {
  assert.deepEqual(connectionSummary('machine', [runtimeOf('core')], [listing('core')], noMask), {
    state: 'online',
    total: 1,
    online: 1,
    failed: 0,
    windows: 0,
    status: 'unknown',
  })
  assert.deepEqual(
    connectionSummary(
      'machine',
      [runtimeOf('core')],
      [listing('core', { spaces: [space('one')] })],
      noMask,
    ).status,
    'unknown',
  )
})

test('a runtime reads as connecting, failed, online or offline, and only online work has a status', () => {
  assert.deepEqual(runtimeStatus(), { state: 'connecting', status: null })
  assert.deepEqual(
    runtimeStatus(
      listing('core', {
        status: 'offline',
        spaces: [space('one', window('attention', 'Attention', 'attention'))],
      }),
    ),
    {
      state: 'offline',
      status: null,
    },
  )
  assert.deepEqual(runtimeStatus(listing('core', { status: 'offline', error: 'No socket' })), {
    state: 'failed',
    status: null,
    reason: 'No socket',
  })
  assert.deepEqual(runtimeStatus(listing('core', { status: 'online', error: 'probe failed' })), {
    state: 'failed',
    status: null,
    reason: 'probe failed',
  })
  assert.deepEqual(
    runtimeStatus(
      listing('core', {
        status: 'online',
        spaces: [
          space('one', window('done', 'Done', 'done'), window('working', 'Working', 'working')),
        ],
      }),
    ),
    { state: 'online', status: 'done' },
  )
  assert.deepEqual(runtimeStatus(listing('core')), { state: 'online', status: 'unknown' })
})
