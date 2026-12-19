import test from 'node:test'
import assert from 'node:assert/strict'
import {
  attentionSummary,
  faviconStatus,
  isCanvasNotification,
  isNotice,
  notificationCurrent,
  notificationKey,
  notificationPresent,
  notificationStands,
  notificationTarget,
} from './notification-model.ts'
import { mergeLiveTopology } from '../workspace/live-topology.ts'
import type { CanvasNotification } from '../../../../shared/notification.ts'
import type { RuntimeSnapshot } from '../../api/types.ts'

const event: CanvasNotification = {
  id: 'event',
  connectionId: 'machine',
  runtimeId: 'runtime',
  kind: 'done',
  title: 'Done',
  paneId: 'pane2',
  terminalId: 'window',
}
const topology: RuntimeSnapshot[] = [
  {
    id: 'runtime',
    name: 'Runtime',
    runtime: 'herdr',
    status: 'online',
    readAt: 0,
    spaces: [
      {
        id: 'space',
        name: 'Space',
        terminals: [
          {
            id: 'window',
            name: 'Window',
            status: 'attention',
            panes: [
              { id: 'pane1', name: '1', status: 'attention', active: true },
              { id: 'pane2', name: '2', status: 'done', active: false },
            ],
          },
          { id: 'another', name: 'Another', status: 'done', panes: [] },
        ],
      },
    ],
  },
]

test('badge counts native terminals once across panes and retains the most urgent state', () => {
  assert.deepEqual(attentionSummary(topology), { count: 2, status: 'attention' })
  assert.deepEqual(attentionSummary([...topology, ...topology]), {
    count: 2,
    status: 'attention',
  })
  assert.deepEqual(attentionSummary([{ ...topology[0]!, error: 'offline' }]), {
    count: 0,
    status: undefined,
  })
})
test('notifications locate a pane within its terminal', () => {
  const target = notificationTarget(event, topology)
  assert.equal(target?.window.id, 'window')
  assert.equal(target?.pane?.status, 'done')
  assert.equal(notificationTarget({ ...event, paneId: 'missing' }, topology), undefined)
  assert.equal(notificationTarget({ ...event, terminalId: 'retired' }, topology), undefined)
  assert.equal(
    notificationTarget({ ...event, runtimeId: undefined }, topology),
    undefined,
    'a machine notice names no window to target',
  )
  assert.equal(
    notificationTarget({ ...event, runtimeId: 'missing' }, topology),
    undefined,
    'an explicit missing Runtime does not fall back to another Runtime on the Connection',
  )
  assert.notEqual(notificationKey(event), notificationKey({ ...event, paneId: 'pane1' }))
})
test('displayed completion survives read acknowledgement, but not a new task', () => {
  const completion = { bootId: 'fixture', sequence: 1 },
    done = { ...event, completion }
  for (const status of ['done', 'idle', 'working', 'attention'] as const) {
    const current = structuredClone(topology)
    const pane = current[0]!.spaces[0]!.terminals[0]!.panes[1]!
    Object.assign(pane, { status, completion })
    assert.equal(
      notificationPresent(done, current),
      status === 'done' || status === 'idle',
      'Only the same completed task remains actionable',
    )
    assert(
      notificationTarget(done, current),
      'Navigation remains possible while the live target is online',
    )
    assert.equal(
      notificationCurrent(done, current),
      status === 'done' || status === 'idle',
      'New stale events still fail entry/effect validation',
    )
    current[0]!.status = 'offline'
    assert(
      notificationPresent(done, current),
      'A temporary offline snapshot does not destroy the event target',
    )
    assert.equal(notificationTarget(done, current), undefined, 'Offline targets cannot be invoked')
    assert.equal(notificationCurrent(done, current), false)
    current[0]!.spaces = []
    assert(
      notificationPresent(done, current),
      'Unavailable discovery is not confirmed target removal',
    )
    current[0]!.status = 'online'
    assert.equal(
      notificationPresent(done, current),
      false,
      'An online authoritative absence removes the target',
    )
  }
  assert.equal(notificationPresent(done, []), false)
  assert.equal(notificationPresent({ ...done, runtimeId: 'missing' }, topology), false)
  assert.equal(notificationPresent({ ...done, paneId: 'removed' }, topology), false)
  assert.equal(
    notificationPresent({ ...done, paneId: undefined, terminalId: 'removed' }, topology),
    false,
  )
  const newer = structuredClone(topology)
  Object.assign(newer[0]!.spaces[0]!.terminals[0]!.panes[1]!, {
    status: 'done',
    completion: { ...completion, sequence: 2 },
  })
  assert.equal(
    notificationPresent(done, newer),
    false,
    'A different completed task cannot keep the prior toast actionable',
  )
})
test('notification frames require known kinds and string identity and content', () => {
  assert(isCanvasNotification(event))
  for (const value of [
    null,
    [],
    { ...event, id: 3 },
    { ...event, body: {} },
    { ...event, kind: 'working' },
  ])
    assert(!isCanvasNotification(value))
})
test('favicon follows working and idle live metadata even when the attention badge is empty', () => {
  for (const status of ['working', 'idle', 'unknown'] as const) {
    const pane = { id: 'pane', name: 'Pane', status, active: true }
    const polled: RuntimeSnapshot[] = [
      {
        id: 'runtime',
        name: 'Runtime',
        runtime: 'herdr',
        status: 'online',
        readAt: 0,
        spaces: [
          {
            id: 'space',
            name: 'Space',
            terminals: [{ id: 'window', name: 'Window', status: 'done', panes: [] }],
          },
        ],
      },
    ]
    const current = mergeLiveTopology(
      polled,
      new Map([['window', { id: 'window', name: 'Window', status, panes: [pane] }]]),
    )
    assert.equal(faviconStatus(current), status)
    assert.deepEqual(attentionSummary(current), { count: 0, status: undefined })
  }
})
test('favicon uses native urgency across panes, excludes offline connections and restores without terminals', () => {
  assert.equal(faviconStatus(topology), 'attention')
  assert.equal(faviconStatus([{ ...topology[0]!, status: 'offline' }]), undefined)
  assert.equal(faviconStatus([{ ...topology[0]!, error: 'offline' }]), undefined)
  assert.equal(faviconStatus([]), undefined)
})

test('only what Canvas itself raises is a notice; a program message is not', () => {
  const program: CanvasNotification = {
    id: 'program',
    connectionId: 'machine',
    runtimeId: 'runtime',
    kind: 'custom',
    origin: 'program',
    terminalId: 'window',
  }
  assert.equal(isNotice(program), false)
  for (const kind of ['asset', 'session', 'failure'] as const)
    assert(isNotice({ ...program, kind, origin: undefined }))
  assert.equal(isNotice(event), false)
  assert.equal(
    notificationPresent({ ...program, kind: 'asset', runtimeId: undefined }, topology),
    true,
    'a machine notice stands without a Runtime to show it',
  )
})

test("a program's notice stands while its window does; an agent's attention while it still asks", () => {
  const program: CanvasNotification = {
    id: 'program',
    connectionId: 'machine',
    runtimeId: 'runtime',
    kind: 'custom',
    origin: 'program',
    title: 'Window',
    body: 'Build finished',
    terminalId: 'window',
    paneId: 'pane1',
  }
  // No window status is ever "custom"; the notice is about the program, not a status.
  assert.equal(notificationStands(program, topology), true)
  assert.equal(notificationStands({ ...program, paneId: 'closed' }, topology), false)
  const attention = { ...program, kind: 'attention' as const, origin: undefined }
  assert.equal(notificationStands(attention, topology), true)
  assert.equal(notificationStands({ ...attention, paneId: 'pane2' }, topology), false)
})

test('quieted terminals stay out of the badge and the favicon', () => {
  const masked = (terminalId: string) => terminalId === 'window'
  assert.deepEqual(attentionSummary(topology, masked), { count: 1, status: 'done' })
  assert.equal(faviconStatus(topology, masked), 'done')
})
