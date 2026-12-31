import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  agentIndicator,
  canvasIndicators,
  runtimeIndicator,
  windowVisualState,
} from './canvas-status.ts'
import type {
  Canvas,
  CanvasNode,
  ProgramStatus,
  RuntimeSnapshot,
  TerminalSnapshot,
} from '../../api/types.ts'

const window = (id: string, name: string, status: ProgramStatus): TerminalSnapshot => ({
  id,
  name,
  status,
  panes: [{ id: `${id}-pane`, name: '1', active: true, status }],
})

const topology: RuntimeSnapshot[] = [
  {
    id: 'a',
    name: 'A',
    runtime: 'herdr',
    status: 'online',
    readAt: 0,
    revision: 0,
    spaces: [
      {
        id: 'space',
        name: 'Space',
        terminals: [
          window('working', 'Working', 'working'),
          window('done', 'Done', 'done'),
          window('attention', 'Attention', 'attention'),
        ],
      },
    ],
  },
]
const terminal = (terminalId: string): CanvasNode => ({
  id: terminalId,
  type: 'terminal',
  x: 0,
  y: 0,
  width: 400,
  height: 300,
})
const canvas = (id: string, nodes: CanvasNode[]): Canvas => ({ id, name: id, nodes })

test('canvas indicators aggregate all linked terminals regardless of spaces or duplicate cards', () => {
  const result = canvasIndicators(
    [
      canvas('done', [terminal('working'), terminal('done'), terminal('done')]),
      canvas('attention', [terminal('done'), terminal('attention')]),
    ],
    topology,
  )
  assert.deepEqual(result.overview, { count: 3, status: 'attention' })
  assert.deepEqual(result.done, { count: 3, status: 'done' })
  assert.deepEqual(result.attention, { count: 2, status: 'attention' })
})

test('empty canvases, nonterminal cards and unreported terminals retain distinct meanings', () => {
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

test('only an online runtime reports a status, and only a fresh view announces it', () => {
  const runtime = topology[0]!,
    window = runtime.spaces[0]!.terminals[2]!
  assert.deepEqual(windowVisualState(runtime, window, true), { status: 'attention', fresh: true })
  assert.deepEqual(windowVisualState(runtime, window, false), { status: 'attention', fresh: false })
  for (const unavailable of [
    { ...runtime, status: 'offline' as const },
    { ...runtime, error: 'disconnected' },
    undefined,
  ])
    assert.deepEqual(windowVisualState(unavailable, window, true), {
      status: 'unknown',
      fresh: false,
    })
  assert.equal(windowVisualState(runtime, undefined, true).status, 'unknown')
})

test('online runtimes count every window across spaces; unavailable ones keep only their reason', () => {
  const source: RuntimeSnapshot = {
    ...topology[0]!,
    readAt: 0,
    revision: 0,
    spaces: [
      ...topology[0]!.spaces,
      { id: 'other', name: 'Other', terminals: [window('idle', 'Idle', 'idle')] },
    ],
  }
  assert.deepEqual(runtimeIndicator(source, 'Connecting'), {
    indicator: { count: 4, status: 'attention' },
  })
  assert.deepEqual(
    runtimeIndicator(
      { ...source, spaces: [{ id: 'empty', name: 'Empty', terminals: [] }] },
      'Connecting',
    ),
    { indicator: { count: 0, status: null } },
  )
  assert.deepEqual(
    runtimeIndicator({ ...source, status: 'offline', error: 'Socket missing' }, 'Connecting'),
    { unavailable: { state: 'offline', text: 'Socket missing' } },
  )
  assert.deepEqual(
    runtimeIndicator({ ...source, error: 'Discovery failed' }, 'Connecting'),
    { unavailable: { state: 'offline', text: 'Discovery failed' } },
    'retained live terminals of a failing runtime are not counted',
  )
  assert.deepEqual(runtimeIndicator({ ...source, status: 'offline' }, 'Connecting'), {
    unavailable: { state: 'offline', text: 'Runtime offline' },
  })
  assert.deepEqual(runtimeIndicator({ ...source, status: 'starting' }, 'Connecting'), {
    unavailable: { state: 'starting', text: 'Starting runtime…' },
  })
  assert.deepEqual(runtimeIndicator({ ...source, status: 'disconnected' }, 'Connecting'), {
    unavailable: { state: 'disconnected', text: 'Disconnected' },
  })
  assert.deepEqual(
    runtimeIndicator(undefined, 'Connecting'),
    { unavailable: { state: 'connecting', text: 'Connecting' } },
    'an undiscovered runtime is still connecting',
  )
})

test('quieted terminals and canvases keep their counts but report nothing', () => {
  const masks = {
    window: (terminalId: string) => terminalId === 'attention',
    canvas: (canvasId: string) => canvasId === 'attention',
  }
  const result = canvasIndicators(
    [
      canvas('done', [terminal('working'), terminal('done')]),
      canvas('attention', [terminal('attention')]),
    ],
    topology,
    () => true,
    masks,
  )
  assert.deepEqual(result.overview, { count: 3, status: 'done' })
  assert.deepEqual(result.done, { count: 2, status: 'done' })
  assert.deepEqual(result.attention, { count: 1, status: 'unknown' })
  assert.deepEqual(runtimeIndicator(topology[0]!, 'Connecting', masks.window), {
    indicator: { count: 3, status: 'done' },
  })
  assert.deepEqual(agentIndicator([{ status: 'done' }, { status: 'working' }], true), {
    count: 2,
    status: 'unknown',
  })
})
