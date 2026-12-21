import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canvasAgents, preferredPane } from './canvas-agents.ts'
import type { Canvas, PaneSnapshot, RuntimeSnapshot } from '../../api/types.ts'

const pane = (id: string, status: PaneSnapshot['status'], agent?: string): PaneSnapshot => ({
  id,
  name: id,
  active: false,
  status,
  ...(agent ? { agent } : {}),
})
test('a minimap click picks the first pane at the highest navigation priority', () => {
  const panes = [
    pane('shell', 'unknown'),
    pane('running', 'working'),
    pane('ready', 'idle'),
    pane('first', 'done'),
    pane('second', 'done'),
    pane('waiting', 'attention'),
  ]
  for (const id of ['waiting', 'first', 'second', 'ready', 'running', 'shell']) {
    const target = preferredPane(panes)
    assert(target)
    assert.equal(target.id, id)
    panes.splice(panes.indexOf(target), 1)
  }
  assert.equal(preferredPane(panes), undefined)
})

const topology: RuntimeSnapshot[] = [
  {
    id: 'a',
    name: 'A',
    runtime: 'herdr',
    status: 'online',
    readAt: 0,
    spaces: [
      {
        id: 's',
        name: 'Space',
        terminals: [
          {
            id: 'w',
            name: 'Work',
            status: 'done',
            panes: [
              pane('one', 'working', 'codex'),
              pane('two', 'done', 'codex'),
              pane('shell', 'unknown'),
            ],
          },
          {
            id: 'other',
            name: 'Other',
            status: 'attention',
            panes: [pane('attention', 'attention', 'claude')],
          },
        ],
      },
    ],
  },
]
const selected: Canvas = {
  id: 'canvas',
  name: 'Canvas',
  nodes: [
    { id: 'w', type: 'terminal', x: 0, y: 0, width: 300, height: 200 },
    {
      id: 'note',
      type: 'note',
      title: 'Note',
      content: '',
      color: 'blue',
      x: 0,
      y: 0,
      width: 300,
      height: 200,
    },
  ],
}

test('canvas agents follow linked native terminals and retain distinct same-name agents without duplicate references', () => {
  const result = canvasAgents(selected, topology)
  assert.deepEqual(
    result.map((item) => item.pane.id),
    ['one', 'two'],
  )
  assert(result.every((item) => item.context === 'A / Space' && item.available))
  assert.equal(canvasAgents({ ...selected, nodes: [] }, topology).length, 0)
  assert.deepEqual(
    canvasAgents(undefined, topology).map((item) => item.pane.id),
    ['one', 'two', 'attention'],
  )
})

test('offline agents retain identity but do not report a stale running or done state', () => {
  const result = canvasAgents(selected, [
    { ...topology[0]!, status: 'offline', error: 'Unavailable' },
  ])
  assert.equal(result.length, 2)
  assert(result.every((item) => !item.available && item.status === 'unknown'))
})

test('agent labels include unknown states, explicit agent states need no label, and unknown shells are omitted', () => {
  const input: RuntimeSnapshot[] = [
    {
      id: 'a',
      name: 'A',
      runtime: 'herdr',
      status: 'online',
      readAt: 0,
      spaces: [
        {
          id: 's',
          name: 'Space',
          terminals: [
            {
              id: 'w',
              name: 'Work',
              status: 'idle',
              panes: [
                pane('labelled', 'unknown', 'codex'),
                pane('explicit', 'idle'),
                pane('shell', 'unknown'),
              ],
            },
          ],
        },
      ],
    },
  ]
  assert.deepEqual(
    canvasAgents(undefined, input).map((item) => item.pane.id),
    ['labelled', 'explicit'],
  )
  input[0]!.spaces[0]!.terminals[0]!.panes[1]!.status = 'done'
  assert.equal(
    canvasAgents(undefined, input)[1]!.status,
    'done',
    'Current displayed read/status projection remains authoritative',
  )
  assert.deepEqual(
    canvasAgents(undefined, input).map((item) => item.pane.id),
    ['labelled', 'explicit'],
    'Status changes cannot move a row under the pointer',
  )
})

function otherRuntime(id: string) {
  const other = structuredClone(topology[0]!)
  other.id = id
  for (const terminal of other.spaces[0]!.terminals) terminal.id = 'other-' + terminal.id
  return other
}

test('a connection aggregates agents from every runtime it has, by runtime id', () => {
  const core = { ...topology[0]!, id: 'runtime-a', name: 'Core' }
  const tui = otherRuntime('runtime-b')
  const listings = [core, tui]
  const agents = canvasAgents(
    undefined,
    listings,
    'native',
    (terminalId) => terminalId === 'other-w',
  )
  assert.deepEqual(
    agents.map((agent) => `${agent.runtimeId}/${agent.pane.id}`),
    [
      'runtime-a/one',
      'runtime-a/two',
      'runtime-a/attention',
      'runtime-b/one',
      'runtime-b/two',
      'runtime-b/attention',
    ],
  )
  assert(
    agents
      .filter((agent) => agent.runtimeId === 'runtime-b' && agent.terminalId === 'other-w')
      .every((agent) => agent.status === 'unknown'),
    'a mute follows the runtime that owns the window, not the connection',
  )
  assert.equal(agents[0]!.context, 'Core / Space')
  assert.equal(
    canvasAgents(
      undefined,
      listings.filter((listing) => listing.id === 'machine'),
    ).length,
    0,
    'a connection id is not a runtime id',
  )
})

test('pane IDs are scoped to their terminal and existing data is never mutated', () => {
  const duplicate = otherRuntime('b')
  const before = JSON.stringify(topology)
  const result = canvasAgents(undefined, [...topology, duplicate, topology[0]!])
  assert.equal(result.length, 6)
  assert.equal(new Set(result.map((item) => item.key)).size, 6)
  assert.equal(JSON.stringify(topology), before)
})

test('status sorting uses each agent pane and preserves native order for equal priorities', () => {
  const before = JSON.stringify(topology)
  const peer = otherRuntime('b')
  const result = canvasAgents(undefined, [peer, ...topology], 'status')
  assert.deepEqual(
    result.map((agent) => `${agent.runtimeId}/${agent.pane.id}`),
    ['b/attention', 'a/attention', 'b/two', 'a/two', 'b/one', 'a/one'],
  )
  assert.deepEqual(
    canvasAgents(selected, topology, 'status').map((agent) => agent.pane.id),
    ['two', 'one'],
  )
  assert.deepEqual(
    canvasAgents(undefined, topology, 'native').map((agent) => agent.pane.id),
    ['one', 'two', 'attention'],
  )
  assert.equal(JSON.stringify(topology), before)
})

test('offline agents sort by their displayed unknown state without disappearing', () => {
  const offline = { ...otherRuntime('offline'), status: 'offline' }
  const result = canvasAgents(undefined, [offline, ...topology], 'status')
  assert.deepEqual(
    result.map((agent) => `${agent.runtimeId}/${agent.pane.id}`),
    ['a/attention', 'a/two', 'a/one', 'offline/one', 'offline/two', 'offline/attention'],
  )
  assert(result.slice(3).every((agent) => !agent.available && agent.status === 'unknown'))
})
