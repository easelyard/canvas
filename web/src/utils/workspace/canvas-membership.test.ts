import test from 'node:test'
import assert from 'node:assert/strict'
import { placeBelow, placeTerminalNodes } from './canvas-membership.ts'

const card = (id: string, x: number, y: number, width: number, height: number) =>
  ({ id, type: 'terminal', x, y, width, height }) as const

test('cards that join a canvas go below everything it holds, three to a row', () => {
  // One card far right, one lower left: neither is ever covered.
  const held = { nodes: [card('left', 0, 400, 500, 300), card('right', 900, 0, 300, 200)] }
  assert.deepEqual(
    placeBelow(held, [
      { width: 360, height: 280 },
      { width: 300, height: 200 },
      { width: 100, height: 100 },
      { width: 50, height: 50 },
    ]),
    [
      { x: 0, y: 724 },
      { x: 384, y: 724 },
      { x: 708, y: 724 },
      { x: 0, y: 1028 },
    ],
  )
})

test('terminals join an empty canvas from its origin, each at its own size', () => {
  const sizes: Record<string, { width: number; height: number }> = {
    one: { width: 100, height: 60 },
    two: { width: 120, height: 80 },
  }
  assert.deepEqual(
    placeTerminalNodes({ nodes: [] }, ['one', 'two'], (id) => sizes[id]!),
    [card('one', 0, 0, 100, 60), card('two', 124, 0, 120, 80)],
  )
})
