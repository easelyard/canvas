import test from 'node:test'
import assert from 'node:assert/strict'
import {
  attentionCount,
  doneToastDuration,
  faviconStatus,
  isCanvasNotification,
  isNotice,
  notificationCurrent,
  notificationPresent,
  notificationStands,
  notificationTarget,
} from './notification-model.ts'
import { notificationKey, type CanvasNotification } from '../../../../shared/notification.ts'
import type { ProgramStatus, RuntimeSnapshot } from '../../api/types.ts'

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
    revision: 0,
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

test('the badge counts each window with something to look at once, however many panes ask', () => {
  assert.equal(attentionCount(topology), 2)
  assert.equal(attentionCount([{ ...topology[0]!, error: 'offline' }]), 0)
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

test('a completion stands until its pane starts another task or is gone', () => {
  const completion = { bootId: 'fixture', sequence: 1 },
    done = { ...event, completion }
  const listing = (status: ProgramStatus, sequence = 1) => {
    const current = structuredClone(topology)
    Object.assign(current[0]!.spaces[0]!.terminals[0]!.panes[1]!, {
      status,
      completion: { ...completion, sequence },
    })
    return current
  }
  for (const [current, stands] of [
    [listing('done'), true],
    [listing('idle'), true],
    [listing('working'), false],
    [listing('attention'), false],
    [listing('done', 2), false],
  ] as const) {
    assert.equal(notificationPresent(done, current), stands)
    assert.equal(notificationCurrent(done, current), stands)
    assert(notificationTarget(done, current), 'its window can still be opened')
  }

  const offline = listing('done')
  offline[0]!.status = 'offline'
  offline[0]!.spaces = []
  assert(notificationPresent(done, offline), 'an offline listing confirms no removal')
  assert.equal(notificationTarget(done, offline), undefined)
  assert.equal(notificationCurrent(done, offline), false)

  assert.equal(notificationPresent(done, []), false)
  for (const removed of [
    { runtimeId: 'missing' },
    { paneId: 'removed' },
    { paneId: undefined, terminalId: 'removed' },
  ])
    assert.equal(notificationPresent({ ...done, ...removed }, topology), false)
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

test('the favicon shows the most urgent status of the runtimes online, attention or not', () => {
  assert.equal(faviconStatus(topology), 'attention')
  for (const status of ['working', 'idle', 'unknown'] as const) {
    const quiet = structuredClone(topology)
    quiet[0]!.spaces[0]!.terminals = [{ id: 'window', name: 'Window', status, panes: [] }]
    assert.equal(faviconStatus(quiet), status)
    assert.equal(attentionCount(quiet), 0)
  }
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
  assert.equal(attentionCount(topology, masked), 1)
  assert.equal(faviconStatus(topology, masked), 'done')
})

test('a completion toast shortens in front and can be lengthened or turned off', () => {
  assert.equal(doneToastDuration('auto', true), 5000)
  assert.equal(doneToastDuration('auto', false), 15000)
  assert.equal(doneToastDuration('long', true), 15000)
  assert.equal(doneToastDuration('off', true), undefined)
})
