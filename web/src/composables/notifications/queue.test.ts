import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { effectScope, nextTick, shallowRef } from 'vue'
import type { CanvasNotification } from '../../../../shared/notification.ts'
import type { ProgramStatus } from '../../../../shared/status.ts'
import type { RuntimeSnapshot } from '../../api/types.ts'
import type { PaneFocus } from '../../utils/workspace/completion-focus.ts'
import { useNotificationQueue, type Notice } from './queue.ts'

const pane = { terminalId: 'window', paneId: 'pane' }
const completion = { bootId: 'boot', sequence: 1 }
const agent = (kind: 'attention' | 'done', id: string = kind): CanvasNotification => ({
  ...pane,
  id,
  kind,
  connectionId: 'machine',
  runtimeId: 'runtime',
  ...(kind === 'done' ? { completion } : {}),
})
const listing = (status: ProgramStatus): RuntimeSnapshot[] => [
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
            status,
            panes: [{ id: 'pane', name: 'Pane', status, active: true, completion }],
          },
        ],
      },
    ],
  },
]

/** A queue on a fake clock over one window, with what it asked to show and remove. */
function open(t: TestContext, status: ProgramStatus) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const topology = shallowRef(listing(status))
  const focus = shallowRef<PaneFocus>()
  const active = shallowRef(true)
  const allowed = shallowRef(true)
  const calls: string[] = []
  const notices: Array<{ notice: Notice; valid(): boolean }> = []
  const scope = effectScope()
  t.after(() => scope.stop())
  const queue = scope.run(() =>
    useNotificationQueue({
      topology: () => topology.value,
      focus: () => focus.value,
      active: () => active.value,
      allowed: () => allowed.value,
      show(notice, valid) {
        calls.push(`show ${notice.event.id}`)
        notices.push({ notice, valid })
      },
      remove: (event) => calls.push(`remove ${event.id}`),
    }),
  )!
  return {
    ...queue,
    calls,
    notices,
    active,
    allowed,
    tick: (ms: number) => t.mock.timers.tick(ms),
    async read(at?: PaneFocus) {
      focus.value = at
      await nextTick()
    },
    async list(next: RuntimeSnapshot[]) {
      topology.value = next
      await nextTick()
    },
  }
}

test('a completion is shown once its pane has stayed done for a second', async (t) => {
  const queue = open(t, 'working')
  assert.equal(queue.receive(agent('done')), true, 'the windows listed do not say so yet')
  queue.tick(2800)
  await queue.list(listing('done'))
  queue.tick(999)
  assert.deepEqual(queue.calls, [], 'the second counts from when they agree, however late')
  queue.tick(1)
  assert.deepEqual(queue.calls, ['show done'])
  assert(queue.accepts('done') && queue.notices[0]!.valid())

  queue.receive(agent('done', 'again'))
  queue.tick(5000)
  assert.deepEqual(queue.calls, ['show done'], 'the same completion is one notice')
  await queue.list(listing('working'))
  assert.deepEqual(queue.calls, ['show done', 'remove done'])
  assert.equal(queue.accepts('done'), false)
})

test('a completion that only passed by, or that nothing listed confirms, is not shown', async (t) => {
  const queue = open(t, 'done')
  queue.receive(agent('done'))
  queue.tick(500)
  await queue.list(listing('working'))
  await queue.list(listing('done'))
  queue.tick(5000)

  await queue.list(listing('working'))
  queue.receive(agent('done'))
  queue.tick(3000)
  await queue.list(listing('done'))
  queue.tick(5000)

  await queue.list([])
  assert.equal(queue.receive(agent('done')), false)
  assert.deepEqual(queue.calls, [])
})

test('a question is shown at once and withdrawn when it is answered or being read', async (t) => {
  const queue = open(t, 'attention')
  queue.receive(agent('attention', 'first'))
  assert.deepEqual(queue.calls, ['show first'])
  await queue.read(pane)
  assert.deepEqual(queue.calls, ['show first', 'remove first'])
  assert.equal(queue.notices[0]!.valid(), false)

  await queue.list(listing('working'))
  await queue.list(listing('attention'))
  queue.receive(agent('attention', 'second'))
  assert.equal(queue.notices[1]!.notice.attended, true, 'nobody is told of a question being read')
  assert(queue.notices[1]!.valid(), 'other pages hear that it is attended')
  await queue.list(listing('working'))
  assert.equal(queue.accepts('second'), false)
})

test('a completion in the pane being read ends as reading moves on', async (t) => {
  const queue = open(t, 'done')
  await queue.read(pane)
  queue.receive(agent('done', 'left'))
  await queue.read()
  queue.tick(5000)
  assert.deepEqual(queue.calls, [])

  await queue.read(pane)
  queue.receive(agent('done', 'stayed'))
  queue.tick(1000)
  assert.deepEqual(queue.notices[0]!.notice.readAt, pane)
  assert(queue.notices[0]!.valid())
  await queue.read()
  assert.equal(queue.notices[0]!.valid(), false, 'it makes no late sound')
})

test('what waits is dropped when the window is quieted or the page is put away', async (t) => {
  const queue = open(t, 'done')
  queue.receive(agent('done'))
  queue.allowed.value = false
  queue.tick(5000)
  queue.allowed.value = true
  queue.receive(agent('done'))
  queue.active.value = false
  await nextTick()
  queue.active.value = true
  await nextTick()
  queue.tick(5000)
  assert.deepEqual(queue.calls, [])
})

test('what Canvas or a program says is shown as it comes', (t) => {
  const queue = open(t, 'working')
  const { terminalId, ...machine } = agent('done')
  queue.receive({ ...machine, id: 'asset', kind: 'asset', assetId: 'a', runtimeId: undefined })
  queue.receive({ ...machine, terminalId, id: 'program', kind: 'custom', origin: 'program' })
  queue.receive({ ...machine, id: 'elsewhere', kind: 'custom', runtimeId: 'gone' })
  assert.deepEqual(queue.calls, ['show asset', 'show program'])
})
