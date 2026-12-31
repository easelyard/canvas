import assert from 'node:assert/strict'
import { test } from 'node:test'
import { workingSet } from './working-set.ts'
import type { PaneSnapshot, RuntimeSnapshot } from '../../api/types.ts'

const pane = (id: string, status: PaneSnapshot['status'], agent?: string): PaneSnapshot => ({
  id,
  name: id,
  active: false,
  status,
  ...(agent ? { agent } : {}),
})
const connection = (
  id: string,
  terminals: RuntimeSnapshot['spaces'][number]['terminals'],
  status: RuntimeSnapshot['status'] = 'online',
): RuntimeSnapshot => ({
  id,
  name: id.toUpperCase(),
  runtime: 'herdr',
  status,
  readAt: 0,
  revision: 0,
  spaces: [{ id: 's', name: 'Space', terminals }],
})
// Reads far older than the recent window unless a test says otherwise.
const ids = (topology: RuntimeSnapshot[], reads: Record<string, number>, now = 3_600_000) =>
  workingSet(topology, reads, now).map((entry) => `${entry.terminalId}/${entry.pane.id}`)

test('entries list each agent pane of read terminals, latest read window first and panes in native order', () => {
  const topology = [
    connection('a', [
      {
        id: 'old',
        name: 'Old',
        status: 'attention',
        panes: [
          pane('one', 'working', 'codex'),
          pane('shell', 'unknown'),
          pane('two', 'attention', 'claude'),
        ],
      },
      {
        id: 'never',
        name: 'Never',
        status: 'attention',
        panes: [pane('agent', 'attention', 'codex')],
      },
      {
        id: 'new',
        name: 'New',
        status: 'done',
        panes: [pane('three', 'done'), pane('four', 'working', 'pi')],
      },
    ]),
  ]
  assert.deepEqual(ids(topology, { old: 1, new: 2 }), [
    'new/three',
    'new/four',
    'old/one',
    'old/two',
  ])
  assert.deepEqual(ids(topology, { old: 3, new: 2 }), [
    'old/one',
    'old/two',
    'new/three',
    'new/four',
  ])
  assert.deepEqual(ids(topology, {}), [], 'never-read terminals are not part of the working set')
})

test('offline terminals have no active agents in the working set', () => {
  const terminals = (id: string) => [
    { id, name: 'W', status: 'working' as const, panes: [pane('p', 'working', 'codex')] },
  ]
  const topology = [
    connection('a', terminals('one'), 'offline'),
    { ...connection('b', terminals('two')), error: 'Discovery failed' },
    connection('c', terminals('three')),
  ]
  assert.deepEqual(
    workingSet(topology, { one: 3, two: 2, three: 1 }).map((entry) => entry.runtimeId),
    ['c'],
  )
})

test('trailing idle and unknown agents are dropped while settled agents between active ones remain', () => {
  const topology = [
    connection('a', [
      {
        id: 'first',
        name: 'First',
        status: 'done',
        panes: [
          pane('idle-head', 'idle'),
          pane('done', 'done', 'codex'),
          pane('idle-tail', 'idle'),
        ],
      },
      {
        id: 'second',
        name: 'Second',
        status: 'working',
        panes: [pane('unknown', 'unknown', 'claude'), pane('working', 'working', 'pi')],
      },
      {
        id: 'third',
        name: 'Third',
        status: 'idle',
        panes: [pane('idle', 'idle'), pane('labelled', 'unknown', 'codex')],
      },
    ]),
  ]
  assert.deepEqual(ids(topology, { first: 3, second: 2, third: 1 }), [
    'first/idle-head',
    'first/done',
    'first/idle-tail',
    'second/unknown',
    'second/working',
  ])
  assert.deepEqual(
    ids(topology, { third: 1 }),
    [],
    'only settled agents leave an empty working set',
  )
})

test('a settled tail stays while it was read within the last fifteen minutes', () => {
  const topology = [
    connection('a', [
      {
        id: 'active',
        name: 'Active',
        status: 'working',
        panes: [pane('agent', 'working', 'codex')],
      },
      { id: 'recent', name: 'Recent', status: 'idle', panes: [pane('idle', 'idle', 'claude')] },
      { id: 'stale', name: 'Stale', status: 'idle', panes: [pane('idle', 'idle', 'pi')] },
    ]),
  ]
  const now = 100 * 60_000,
    minute = 60_000
  const reads = {
    active: now - 30 * minute,
    recent: now - 40 * minute,
    stale: now - 50 * minute,
  }
  assert.deepEqual(
    ids(topology, reads, now),
    ['active/agent'],
    'stale settled terminals after the last active one are trimmed',
  )
  assert.deepEqual(
    ids(topology, { ...reads, recent: now - 14 * minute }, now),
    ['recent/idle', 'active/agent'],
    'a recently read settled window stays',
  )
  assert.deepEqual(
    ids(topology, { recent: now - 14 * minute, stale: now - 16 * minute }, now),
    ['recent/idle'],
    'recency alone keeps an all-idle head',
  )
})

test('a quieted window keeps its membership and reports nothing', () => {
  const topology = [
    connection('a', [
      {
        id: 'busy',
        name: 'Busy',
        status: 'working',
        panes: [pane('agent', 'working', 'codex')],
      },
      { id: 'stale', name: 'Stale', status: 'idle', panes: [pane('idle', 'idle', 'claude')] },
    ]),
  ]
  const muted = (terminalId: string) => terminalId === 'busy'
  assert.deepEqual(
    workingSet(topology, { busy: 3, stale: 1 }, 3_600_000, muted).map((entry) => [
      entry.terminalId,
      entry.status,
    ]),
    [['busy', 'unknown']],
    'the settled tail still ages out exactly as it would unmasked',
  )
})
