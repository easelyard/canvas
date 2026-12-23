import { setImmediate as settle } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CompletionToken } from '../shared/completion.ts'
import type { CompletionReads } from './completion-reads.ts'
import { NotificationIntake } from './notification-intake.ts'
import type { RuntimeConnection } from './model.ts'

const connection = {
  id: 'cvu_111111111111',
  connectionId: 'cvr_222222222222',
} as unknown as RuntimeConnection
const initial: CompletionToken = { bootId: 'boot', sequence: 1 }

function harness() {
  let current = initial
  const emitted: Array<{ terminalId?: string; completion?: CompletionToken }> = []
  const reads = {
    observeSnapshot() {},
    completion: () => ({ windowId: 'window', completion: current }),
    disconnected() {},
  } as unknown as CompletionReads
  const window = {
    closed: false,
    proc: {
      completionSnapshot: () => ({
        state: { bootId: initial.bootId, revision: 0 },
        windows: [
          {
            id: 'window',
            name: 'window',
            status: 'idle' as const,
            panes: [
              {
                id: 'pane',
                name: 'pane',
                active: false,
                status: 'idle' as const,
                completion: initial,
              },
            ],
          },
        ],
      }),
    },
    agentReports: () => true,
  }
  const intake = new NotificationIntake(
    (_, id) => (id === 'window' ? 'cvt_111111111111' : undefined),
    reads,
    () => window,
    () => true,
  )
  intake.notifications.subscribe((event) => emitted.push(event))
  return {
    intake,
    window,
    emitted,
    advance: (sequence: number) => {
      current = { bootId: initial.bootId, sequence }
    },
  }
}

const receive = (intake: NotificationIntake, window: object) =>
  intake.receive(connection, window as never, { kind: 'done', paneId: 'pane', windowId: 'window' })

test('a completion the boot snapshot already holds is not delivered again', async () => {
  const { intake, window, emitted } = harness()
  intake.observe(connection)
  receive(intake, window)
  await settle()
  assert.equal(emitted.length, 0)
  intake[Symbol.dispose]()
})

test('a newer completion of the same pane is delivered once, with its window', async () => {
  const { intake, window, emitted, advance } = harness()
  intake.observe(connection)
  advance(2)
  receive(intake, window)
  receive(intake, window)
  await settle()
  assert.deepEqual(
    emitted.map((event) => [event.terminalId, event.completion?.sequence]),
    [['cvt_111111111111', 2]],
  )
  intake[Symbol.dispose]()
})
