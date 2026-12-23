import test from 'node:test'
import assert from 'node:assert/strict'
import { lastWindowCanvas } from './window-canvas.ts'
import type { Canvas } from '../../api/types.ts'

const canvases: Canvas[] = [
  {
    id: 'canvas-a',
    name: 'A',
    nodes: [
      {
        type: 'terminal',
        id: 'window',
        x: 0,
        y: 0,
        width: 500,
        height: 300,
      },
    ],
  },
]

test('a window returns to the canvas it was last used on only while that canvas still shows it', () => {
  const saved = {
    getItem: (key: string) => (key === 'canvas:window-canvas:backend-a' ? 'canvas-a' : null),
  }
  assert.equal(lastWindowCanvas('backend-a', 'window', canvases, saved), 'canvas-a')
  assert.equal(lastWindowCanvas('backend-a', 'another', canvases, saved), 'overview')
  assert.equal(lastWindowCanvas('backend-a', 'window', [], saved), 'overview')
  assert.equal(lastWindowCanvas('backend-b', 'window', canvases, saved), 'overview')
  const blocked = {
    getItem() {
      throw new Error('Unavailable')
    },
  }
  assert.equal(lastWindowCanvas('backend-a', 'window', canvases, blocked), 'overview')
})
