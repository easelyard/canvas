import test from 'node:test'
import assert from 'node:assert/strict'
import { overviewTopology, overviewSpaceLayout, overviewStatuses } from './overview.ts'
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
    revision: 0,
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
    revision: 0,
    spaces: [{ id: 'idle-space', name: 'idle-space', terminals: [window('b-idle', 'idle')] }],
  },
]

test('overview status order stays within each space and retains native order for ties', () => {
  const topology = fixture()
  const original = structuredClone(topology)
  assert.equal(overviewTopology(topology, { statuses: overviewStatuses }, 'native'), topology)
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

test('the window being interacted with stays listed after its status leaves the filter', () => {
  const topology = fixture(),
    listed = (interacting?: string) =>
      overviewTopology(
        topology,
        { statuses: ['done'] },
        'native',
        interacting,
      )[0]!.spaces[0]!.terminals.map((window) => window.id)
  const before = listed('done-1')
  topology[0]!.spaces[0]!.terminals.find((window) => window.id === 'done-1')!.status = 'idle'
  assert.deepEqual(listed('done-1'), before)
  assert.deepEqual(listed(), ['done-2'])
})

test('offline groups keep their terminal order even when status is unknown', () => {
  const runtime = fixture()[0]!
  runtime.status = 'offline'
  for (const space of runtime.spaces)
    for (const terminal of space.terminals) terminal.status = 'unknown'
  assert.deepEqual(
    overviewTopology([runtime], { statuses: [] }, 'status')[0]!.spaces,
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
