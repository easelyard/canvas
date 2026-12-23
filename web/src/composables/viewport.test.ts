import { test } from 'node:test'
import assert from 'node:assert/strict'
import { preserveCanvasCenter } from './viewport.ts'

const portrait = { layoutWidth: 390, width: 390, height: 800 }
const landscape = { layoutWidth: 844, width: 844, height: 346 }

test('rotation keeps the world point at the centre of the canvas', () => {
  const camera = { x: -110, y: 27, zoom: 0.6 }
  const rotated = preserveCanvasCenter(camera, portrait, landscape)
  assert.deepEqual(rotated, { x: 117, y: -200, zoom: 0.6 })
  assert.deepEqual(preserveCanvasCenter(rotated, landscape, portrait), camera)
})

test('a keyboard that only changes the height, or an unreadable saved frame, never moves the camera', () => {
  const camera = { x: 20, y: 40, zoom: 0.8 }
  assert.equal(preserveCanvasCenter(camera, portrait, { ...portrait, height: 380 }), camera)
  assert.equal(preserveCanvasCenter(camera, undefined, portrait), camera)
  assert.equal(preserveCanvasCenter(camera, { width: 'invalid' }, portrait), camera)
})
