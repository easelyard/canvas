import test from 'node:test'
import assert from 'node:assert/strict'
import {
  overviewFocusStatuses,
  overviewTopology,
  overviewSpaceLayout,
  overviewStatuses,
} from './overview.ts'
import type { ProgramStatus, RuntimeSnapshot, TerminalSnapshot } from '../../api/types.ts'

const window = (id: string, status: ProgramStatus): TerminalSnapshot => ({
  id,
  name: id,
  status,
  panes: [{ id: `${id}-pane`, name: '1', active: true, status }],
})
const fixture = (): RuntimeSnapshot[] => [
  {
    id: 'a',
    name: 'a',
    runtime: 'hc',
    status: 'online',
    readAt: 0,
    spaces: [
      {
        id: 'first',
        name: 'first',
        terminals: [
          window('working-1', 'working'),
          window('done-1', 'done'),
          window('working-2', 'working'),
          window('attention', 'attention'),
          window('done-2', 'done'),
          window('idle', 'idle'),
          window('unknown', 'unknown'),
        ],
      },
      {
        id: 'second',
        name: 'second',
        terminals: [window('second-working', 'working'), window('second-done', 'done')],
      },
      { id: 'empty', name: 'empty', terminals: [] },
    ],
  },
  {
    id: 'b',
    name: 'b',
    runtime: 'hc',
    status: 'online',
    readAt: 0,
    spaces: [{ id: 'idle-space', name: 'idle-space', terminals: [window('b-idle', 'idle')] }],
  },
]

test('overview status order stays within each space and retains native order for ties', () => {
  const topology = fixture(),
    original = structuredClone(topology)
  assert.deepEqual(
    overviewTopology(
      topology,
      { statuses: overviewStatuses },
      'native',
    )[0]!.spaces[0]!.terminals.map((window) => window.id),
    topology[0]!.spaces[0]!.terminals.map((window) => window.id),
  )
  const sorted = overviewTopology(topology, { statuses: overviewStatuses }, 'status')
  assert.deepEqual(
    sorted[0]!.spaces.map((space) => space.id),
    ['first', 'second'],
  )
  assert.deepEqual(
    sorted[0]!.spaces[0]!.terminals.map((window) => window.id),
    ['attention', 'done-1', 'done-2', 'working-1', 'working-2', 'idle', 'unknown'],
  )
  assert.deepEqual(
    sorted[0]!.spaces[1]!.terminals.map((window) => window.id),
    ['second-done', 'second-working'],
  )
  assert.deepEqual(topology, original)
})

test('overview filtering uses window aggregates, removes empty groups and supports multiple statuses', () => {
  const topology = fixture()
  topology[0]!.spaces[0]!.terminals[0]!.panes = [
    { id: 'done-pane', name: 'done', status: 'done', active: false },
    { id: 'blocked-pane', name: 'blocked', status: 'attention', active: true },
  ]
  topology[0]!.spaces[0]!.terminals[0]!.status = 'attention'
  const filtered = overviewTopology(topology, { statuses: ['done', 'unknown'] }, 'native')
  assert.deepEqual(
    filtered.map((connection) => connection.id),
    ['a'],
  )
  assert.deepEqual(
    filtered[0]!.spaces.map((space) => space.id),
    ['first', 'second'],
  )
  assert.deepEqual(
    filtered[0]!.spaces[0]!.terminals.map((window) => window.id),
    ['done-1', 'done-2', 'unknown'],
  )
  assert.deepEqual(overviewTopology(topology, { statuses: [] }, 'status'), [])
})

test('focus preset keeps attention, completed and working terminals', () => {
  const visible = overviewTopology(fixture(), { statuses: overviewFocusStatuses }, 'native')
  assert.deepEqual(
    visible.flatMap((connection) =>
      connection.spaces.flatMap((space) => space.terminals.map((window) => window.id)),
    ),
    ['working-1', 'done-1', 'working-2', 'attention', 'done-2', 'second-working', 'second-done'],
  )
})

test('the interacting native window remains visible after done is acknowledged as idle until interaction ends', () => {
  const topology = fixture(),
    interaction = { terminalId: 'done-1' }
  const before = overviewTopology(topology, { statuses: ['done'] }, 'native', interaction)
  topology[0]!.spaces[0]!.terminals.find((window) => window.id === 'done-1')!.status = 'idle'
  const during = overviewTopology(topology, { statuses: ['done'] }, 'native', interaction)
  assert.deepEqual(
    during.map((connection) =>
      connection.spaces.map((space) => space.terminals.map((window) => window.id)),
    ),
    before.map((connection) =>
      connection.spaces.map((space) => space.terminals.map((window) => window.id)),
    ),
  )
  assert.equal(
    during[0]!.spaces[0]!.terminals.find((window) => window.id === 'done-1')?.status,
    'idle',
  )
  assert.equal(
    overviewTopology(topology, { statuses: ['done'] }, 'native')[0]!.spaces[0]!.terminals.some(
      (window) => window.id === 'done-1',
    ),
    false,
  )
})

test('interaction exemption follows the terminal, preserving grouping, status ordering and filter choices', () => {
  const topology = fixture(),
    selected = ['done'] as const
  topology[1]!.spaces[0]!.terminals.push(window('other', 'working'))
  const original = structuredClone(topology)
  const visible = overviewTopology(topology, { statuses: selected }, 'status', {
    terminalId: 'working-1',
  })
  assert.deepEqual(
    visible.map((connection) => connection.id),
    ['a'],
  )
  assert.deepEqual(
    visible[0]!.spaces[0]!.terminals.map((window) => window.id),
    ['done-1', 'done-2', 'working-1'],
  )
  assert.deepEqual(
    overviewTopology(topology, { statuses: [] }, 'native', {
      terminalId: 'other',
    }).map((connection) => [
      connection.id,
      connection.spaces.map((space) => space.terminals.map((window) => window.id)),
    ]),
    [['b', [['other']]]],
  )
  assert.deepEqual(
    overviewTopology(topology, { statuses: [] }, 'native', {
      terminalId: 'missing',
    }),
    [],
  )
  assert.deepEqual(topology, original)
  assert.deepEqual(selected, ['done'])
})

test('offline groups keep their terminal order even when status is unknown', () => {
  const runtime = fixture()[0]!
  runtime.status = 'offline'
  for (const space of runtime.spaces)
    for (const terminal of space.terminals) terminal.status = 'unknown'
  assert.deepEqual(
    overviewTopology([runtime], { statuses: overviewFocusStatuses }, 'status')[0]!.spaces,
    runtime.spaces.slice(0, 2),
  )
})

const card = (width: number, height: number) => ({ width, height }),
  fallback = card(800, 450)
const placed = (layout: ReturnType<typeof overviewSpaceLayout>) =>
  layout.cards.map(({ x, y, width, height }) => [x, y, width, height])

test('an unwrapped space keeps one row whose create card takes the last width and tallest height', () => {
  const layout = overviewSpaceLayout(
    [card(400, 300), card(600, 500), card(200, 100)],
    0,
    true,
    fallback,
  )
  assert.deepEqual(placed(layout), [
    [0, 0, 400, 300],
    [416, 0, 600, 500],
    [1032, 0, 200, 100],
    [1248, 0, 200, 500],
  ])
  assert.deepEqual([layout.width, layout.height], [1448, 500])
  assert.deepEqual(overviewSpaceLayout([], 0, true, fallback), {
    cards: [{ x: 0, y: 0, ...fallback }],
    width: 800,
    height: 450,
  })
  assert.deepEqual(
    overviewSpaceLayout([card(400, 300)], 3, false, fallback),
    overviewSpaceLayout([card(400, 300)], 0, false, fallback),
  )
  const offset = overviewSpaceLayout([card(400, 300), card(600, 500)], 1, true, fallback, {
    x: 24,
    y: 34,
  })
  assert.deepEqual(placed(offset), [
    [24, 34, 400, 300],
    [24, 350, 600, 500],
    [24, 866, 600, 500],
  ])
  assert.deepEqual([offset.width, offset.height], [600, 1332])
})

test('wrapping counts the create card as a slot: it ends a short last row or starts the next row', () => {
  const terminals = [card(400, 300), card(600, 500), card(200, 100), card(300, 200), card(500, 250)]
  const layout = overviewSpaceLayout(terminals, 2, true, fallback)
  assert.deepEqual(placed(layout), [
    [0, 0, 400, 300],
    [416, 0, 600, 500],
    [0, 516, 200, 100],
    [216, 516, 300, 200],
    [0, 732, 500, 250],
    [516, 732, 500, 250],
  ])
  assert.deepEqual([layout.width, layout.height], [1016, 982])
  const exact = overviewSpaceLayout(terminals.slice(0, 4), 2, true, fallback)
  assert.deepEqual(placed(exact).slice(2), [
    [0, 516, 200, 100],
    [216, 516, 300, 200],
    [0, 732, 300, 200],
  ])
  assert.deepEqual([exact.width, exact.height], [1016, 932])
  assert.deepEqual(
    placed(overviewSpaceLayout(terminals.slice(0, 4), 0, true, fallback)).at(-1),
    [1564, 0, 300, 500],
  )
  assert.deepEqual(
    placed(overviewSpaceLayout(terminals, 2, false, fallback)).map((value) => value[1]),
    [0, 0, 516, 516, 732],
  )
  assert.equal(overviewSpaceLayout(terminals, 2, false, fallback).width, 1016)
})
