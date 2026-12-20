import test from 'node:test'
import assert from 'node:assert/strict'
import {
  focusedCompletionStatus,
  projectFocusedTopology,
  type PaneFocus,
} from './completion-focus.ts'
import { notificationCurrent } from '../notifications/notification-model.ts'
import type { ProgramStatus, RuntimeSnapshot } from '../../api/types.ts'
import type { CanvasNotification } from '../../../../shared/notification.ts'

const token = { bootId: 'boot', sequence: 12 }
const focus: PaneFocus = { terminalId: 'window', paneId: 'left' }
const listing = (status: ProgramStatus): RuntimeSnapshot[] => [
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
            status: 'done',
            panes: [
              {
                id: 'left',
                name: 'Left',
                active: true,
                status,
                ...(status === 'done' || status === 'idle' ? { completion: token } : {}),
              },
              {
                id: 'right',
                name: 'Right',
                active: false,
                status: 'done',
                completion: { ...token, sequence: 5 },
              },
            ],
          },
        ],
      },
    ],
  },
]

test('an attended completion holds its previous painted color then becomes idle without a Done frame', () => {
  const initial = listing('working')
  const working = focusedCompletionStatus(initial, focus)
  assert.equal(working?.status, 'working')
  assert.equal(projectFocusedTopology(initial, working), initial)
  const received = focusedCompletionStatus(listing('done'), focus, working)
  assert.equal(received?.status, 'working')
  const stale = focusedCompletionStatus(
    listing('done'),
    { ...focus, painted: { ...token, sequence: 11 } },
    received,
  )
  assert.equal(stale?.status, 'working')
  const painted = focusedCompletionStatus(listing('done'), { ...focus, painted: token }, stale)
  assert.equal(painted?.status, 'idle')
  assert.equal(
    focusedCompletionStatus(listing('attention'), { ...focus, painted: token }, painted)?.status,
    'attention',
  )
})

test('pane presentation changes only the attended pane and preserves sibling unread aggregation', () => {
  const connection = listing('done')
  const viewed = focusedCompletionStatus(connection, { ...focus, painted: token })
  const projected = projectFocusedTopology(connection, viewed)[0]!.spaces[0]!.terminals[0]!
  assert.equal(projected.panes[0]!.status, 'idle')
  assert.equal(projected.panes[1]!.status, 'done')
  assert.equal(projected.status, 'done')
  assert.equal(
    connection[0]!.spaces[0]!.terminals[0]!.panes[0]!.status,
    'done',
    'raw shared metadata is not mutated',
  )
})

test('paused attention and different panes cannot inherit another pane color or acknowledge stale boots', () => {
  const previous = focusedCompletionStatus(listing('working'), focus)
  assert.equal(focusedCompletionStatus(listing('done'), undefined, previous), undefined)
  assert.equal(
    focusedCompletionStatus(listing('done'), { ...focus, paneId: 'right' }, previous)?.status,
    'done',
  )
  assert.equal(
    focusedCompletionStatus(listing('done'), { ...focus, painted: { ...token, bootId: 'old' } })
      ?.status,
    'done',
  )
  assert.equal(
    focusedCompletionStatus([{ ...listing('done')[0]!, status: 'offline' }], focus),
    undefined,
  )
})

test('completion events remain current after shared read but not after a new task or another completion', () => {
  const event: CanvasNotification = {
    id: 'event',
    connectionId: 'connection',
    runtimeId: 'runtime',
    terminalId: 'window',
    paneId: 'left',
    kind: 'done',
    title: 'Done',
    completion: token,
  }
  assert(notificationCurrent(event, listing('done')))
  assert(notificationCurrent(event, listing('idle')))
  assert(!notificationCurrent(event, listing('working')))
  assert(
    !notificationCurrent({ ...event, completion: { ...token, sequence: 11 } }, listing('idle')),
  )
  assert(!notificationCurrent({ ...event, completion: undefined }, listing('done')))
})
