import test from 'node:test'
import assert from 'node:assert/strict'
import { terminalMuted } from './do-not-disturb.ts'

test('a terminal is quieted by its setting, every canvas showing it, or an agent holding it', () => {
  const muted = (windowMuted: boolean, canvases: string[], quiet: string[], held = false) =>
    terminalMuted({
      windowMuted,
      canvases,
      canvasMuted: (canvasId) => quiet.includes(canvasId),
      held,
    })
  assert.equal(muted(true, ['a', 'b'], []), true)
  assert.equal(muted(false, [], []), false, 'no canvas holds back a terminal on none')
  assert.equal(muted(false, ['a', 'b'], ['a']), false)
  assert.equal(muted(false, ['a', 'b'], ['a', 'b']), true)
  assert.equal(muted(false, [], [], true), true)
})
