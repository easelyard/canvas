import test from 'node:test'
import assert from 'node:assert/strict'
import { agentNotificationAllowed } from './dnd.ts'

test('an agent interrupts unless its terminal, or every canvas showing it, is quieted', () => {
  const allowed = (windowMuted: boolean, canvases: string[], muted: string[]) =>
    agentNotificationAllowed({
      windowMuted,
      canvases,
      canvasMuted: (canvasId) => muted.includes(canvasId),
    })
  assert.equal(allowed(true, ['a', 'b'], []), false)
  assert.equal(allowed(false, [], []), true, 'no canvas holds back a terminal on none')
  assert.equal(allowed(false, ['a', 'b'], ['a']), true)
  assert.equal(allowed(false, ['a', 'b'], ['a', 'b']), false)
})
