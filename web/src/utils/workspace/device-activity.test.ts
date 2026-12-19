import test from 'node:test'
import assert from 'node:assert/strict'
import { DEVICE_QUIET_MS } from '../../../../shared/device-activity.ts'
import type { DeviceActivity } from '../../../../shared/presence.ts'
import { activityWindows } from './device-activity.ts'

function row(id: number, activeAt: number, canvas: string, cardId?: string): DeviceActivity {
  return {
    id,
    startedAt: activeAt,
    activeAt,
    canvas: { id: canvas, name: canvas },
    card: cardId ? { id: cardId, kind: 'note' } : undefined,
    width: 1024,
    height: 768,
  }
}

test('activity windows measure idle time from the end of one row to the start of the next', () => {
  const time = DEVICE_QUIET_MS
  const latest = { ...row(3, 6 * time, 'A'), startedAt: 3 * time }
  const rows = [latest, row(2, 2 * time, 'B'), row(1, time - 1, 'A')]
  assert.deepEqual(
    activityWindows(rows).map(({ from, to }) => [from, to]),
    [
      [2 * time, 6 * time],
      [time - 1, time - 1],
    ],
  )
})

test('each canvas keeps its latest view per object, with canvas-only actions distinct', () => {
  const rows = [
    row(5, 5, 'A', 'note'),
    row(4, 4, 'A'),
    row(3, 3, 'B', 'note'),
    row(2, 2, 'A', 'note'),
    row(1, 1, 'A', 'file'),
  ]
  const [dot] = activityWindows(rows)
  assert.deepEqual(
    Array.from(dot!.canvases.values(), ({ targets }) =>
      Array.from(targets.values(), ({ view, count }) => [view.id, count]),
    ),
    [
      [
        [5, 2],
        [4, 1],
        [1, 1],
      ],
      [[3, 1]],
    ],
  )
})
