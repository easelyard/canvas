import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canvasesWithCard,
  nodeForCard,
  placeBelow,
  placeTerminalNodes,
} from './canvas-membership.ts'
import type { AssetCanvasNode, Canvas, CanvasNode, TerminalCanvasNode } from '../../api/types.ts'

const terminal = (id: string, x = 0, y = 0, width = 400, height = 300): TerminalCanvasNode => ({
  id,
  type: 'terminal',
  x,
  y,
  width,
  height,
})
const note = (id: string): CanvasNode => ({
  id,
  type: 'note',
  title: 'Note',
  content: '',
  color: 'blue',
  x: 0,
  y: 0,
  width: 300,
  height: 200,
})
const asset = (id: string): CanvasNode => ({
  id,
  type: 'asset',
  asset: { id } as AssetCanvasNode['asset'],
  x: 0,
  y: 0,
  width: 320,
  height: 240,
})
const canvas = (id: string, nodes: CanvasNode[]): Canvas => ({ id, name: id, nodes })

test('all cards use their object ID', () => {
  const target = canvas('target', [note('n'), asset('asset-1'), terminal('w')])
  assert.equal(nodeForCard(target, 'n')?.id, 'n')
  assert.equal(nodeForCard(target, 'asset-1')?.id, 'asset-1')
  assert.equal(nodeForCard(target, 'missing'), undefined)
  assert.equal(nodeForCard(target, 'asset-2'), undefined)
})

test('canvases are listed in the given order and only when they hold the window or card', () => {
  const canvases = [
    canvas('one', [terminal('w1')]),
    canvas('two', [note('n')]),
    canvas('three', [terminal('w1'), asset('asset-1')]),
  ]
  assert.deepEqual(
    canvasesWithCard(canvases, 'w1').map((item) => item.id),
    ['one', 'three'],
  )
  assert.deepEqual(
    canvasesWithCard(canvases, 'n').map((item) => item.id),
    ['two'],
  )
  assert.deepEqual(
    canvasesWithCard(canvases, 'asset-1').map((item) => item.id),
    ['three'],
  )
  assert.deepEqual(canvasesWithCard(canvases, 'absent'), [])
})

test('new terminals start below what the canvas holds, three to a row with the shared gap', () => {
  const sizes: Record<string, { width: number; height: number }> = {
    one: { width: 100, height: 60 },
    two: { width: 120, height: 80 },
    three: { width: 80, height: 40 },
    four: { width: 100, height: 60 },
  }
  const placed = placeTerminalNodes(
    canvas('c', [terminal('w', 0, 10, 100, 60), note('n')]),
    ['one', 'two', 'three', 'four'],
    (item) => sizes[item]!,
  )
  // The note ends lowest at y 200, so the first row starts 24 below it.
  assert.deepEqual(
    placed.map(({ id, x, y, width, height }) => ({ id, x, y, width, height })),
    [
      { id: 'one', x: 0, y: 224, width: 100, height: 60 },
      { id: 'two', x: 124, y: 224, width: 120, height: 80 },
      { id: 'three', x: 268, y: 224, width: 80, height: 40 },
      { id: 'four', x: 0, y: 328, width: 100, height: 60 },
    ],
  )
})

test('an empty canvas starts its terminals at the origin and asks for no node without items', () => {
  const placed = placeTerminalNodes(canvas('empty', []), ['w'], () => ({ width: 400, height: 300 }))
  assert.deepEqual(placed, [
    {
      id: 'w',
      type: 'terminal',
      x: 0,
      y: 0,
      width: 400,
      height: 300,
    },
  ])
  assert.deepEqual(
    placeTerminalNodes(canvas('empty', []), [], () => ({ width: 400, height: 300 })),
    [],
  )
})

test('every card joining a canvas lands below what it holds, never on another card', () => {
  // A note far right and a terminal lower left: a card used to land at the right edge, at y 80,
  // over whatever sat there. Every kind now goes below everything, at its own size.
  const held = canvas('c', [terminal('w', 0, 400, 500, 300), { ...note('n'), x: 900, y: 0 }])
  assert.deepEqual(placeBelow(held, [{ width: 360, height: 280 }]), [{ x: 0, y: 724 }])
  // Cards of different kinds share the row rule a batch of terminals follows.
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
  const placed = placeBelow(held, [{ width: 360, height: 280 }])[0]!
  for (const node of held.nodes)
    assert.ok(
      placed.y >= node.y + node.height || placed.x >= node.x + node.width,
      `does not overlap ${node.id}`,
    )
})
