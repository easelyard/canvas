import { test } from 'node:test'
import assert from 'node:assert/strict'
import { viewportFrame } from './viewport-frame.ts'

const layout = { width: 384, height: 823 }
const visual = { width: 384, height: 535, offsetTop: 36, offsetLeft: 0 }

test('the visual viewport frames the page only under the policy that resizes it', () => {
  const whole = { ...layout, top: 0, left: 0 }
  // The other two policies already took the keyboard off the layout height.
  assert.deepEqual(viewportFrame(layout, visual, 'resizes-content'), whole)
  assert.deepEqual(viewportFrame(layout, visual, 'overlays-content'), whole)
  assert.deepEqual(viewportFrame(layout, visual, 'resizes-visual'), {
    width: 384,
    height: 535,
    top: 36,
    left: 0,
  })
})

test('missing or unusable visual measurements fall back to the layout', () => {
  const broken = { width: NaN, height: 0, offsetTop: -2, offsetLeft: NaN }
  for (const measured of [undefined, broken])
    assert.deepEqual(viewportFrame(layout, measured, 'resizes-visual'), {
      ...layout,
      top: 0,
      left: 0,
    })
})
