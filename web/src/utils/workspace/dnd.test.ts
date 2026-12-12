import test from 'node:test'
import assert from 'node:assert/strict'
import { agentNotificationAllowed, windowDndKey } from './dnd.ts'

const quiet = new Set(['muted'])

test('a quieted terminal never interrupts, whichever canvas shows it', () => {
  assert.equal(
    agentNotificationAllowed({
      windowMuted: true,
      canvases: ['overview', 'awake'],
      canvasMuted: () => false,
    }),
    false,
  )
})

test('a terminal on no canvas is not held back by a canvas, only by its own quiet', () => {
  assert.equal(
    agentNotificationAllowed({ windowMuted: false, canvases: [], canvasMuted: () => true }),
    true,
  )
})

test('the notice is held back only while every canvas showing the terminal is quieted', () => {
  const canvases = ['overview', 'working-set', 'custom']
  assert.equal(
    agentNotificationAllowed({
      windowMuted: false,
      canvases,
      canvasMuted: (canvasId) => quiet.has(canvasId),
    }),
    true,
  )
  assert.equal(
    agentNotificationAllowed({
      windowMuted: false,
      canvases,
      canvasMuted: () => true,
    }),
    false,
  )
  // One awake canvas is enough, wherever it comes in the list.
  assert.equal(
    agentNotificationAllowed({
      windowMuted: false,
      canvases,
      canvasMuted: (canvasId) => canvasId !== 'custom',
    }),
    true,
  )
})

test('a window and a canvas of the same id keep distinct quiet marks', () => {
  assert.equal(windowDndKey('connection', 'window'), 'connection/window')
  assert.notEqual(windowDndKey('connection', 'window'), windowDndKey('connection', 'other'))
})
