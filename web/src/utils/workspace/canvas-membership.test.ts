import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canvasesWithCard,
  canvasesWithWindow,
  nodeForCard,
  nodeForWindow,
  placeTerminalNodes,
} from './canvas-membership.ts'
import type { AssetCanvasNode, Canvas, CanvasNode, TerminalCanvasNode } from '../../api/types'

const terminal = (
  id: string,
  sourceId: string,
  windowId: string,
  x = 0,
  y = 0,
  width = 400,
  height = 300,
): TerminalCanvasNode => ({
  id,
  type: 'terminal',
  sourceId,
  spaceId: 'space',
  windowId,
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
const asset = (id: string, assetId: string): CanvasNode => ({
  id,
  type: 'asset',
  assetId,
  asset: { id: assetId } as AssetCanvasNode['asset'],
  x: 0,
  y: 0,
  width: 320,
  height: 240,
})
const canvas = (id: string, nodes: CanvasNode[]): Canvas => ({ id, name: id, nodes })

test('a window is found by its connection and window, not by an equal id in another canvas', () => {
  const first = canvas('first', [terminal('card', 'a', 'w1'), terminal('other', 'b', 'w2')])
  const second = canvas('second', [terminal('card', 'b', 'w1')])
  assert.equal(nodeForWindow(first, 'a', 'w1')?.id, 'card')
  assert.equal(nodeForWindow(first, 'b', 'w2')?.id, 'other')
  assert.equal(nodeForWindow(first, 'b', 'w1'), undefined)
  assert.equal(nodeForWindow(second, 'b', 'w1')?.id, 'card')
})

test('a card is found by its node, and an Asset also by the Asset it shows', () => {
  const target = canvas('target', [note('n'), asset('a1', 'asset-1'), terminal('t', 's', 'w')])
  assert.equal(nodeForCard(target, 'n')?.id, 'n')
  assert.equal(nodeForCard(target, 'missing', 'asset-1')?.id, 'a1')
  assert.equal(nodeForCard(target, 'a1', 'asset-1')?.id, 'a1')
  assert.equal(nodeForCard(target, 'missing'), undefined)
  assert.equal(nodeForCard(target, 'missing', 'asset-2'), undefined)
})

test('canvases are listed in the given order and only when they hold the window or card', () => {
  const canvases = [
    canvas('one', [terminal('t1', 'a', 'w1')]),
    canvas('two', [note('n')]),
    canvas('three', [terminal('t2', 'a', 'w1'), asset('a1', 'asset-1')]),
  ]
  assert.deepEqual(
    canvasesWithWindow(canvases, 'a', 'w1').map((item) => item.id),
    ['one', 'three'],
  )
  assert.deepEqual(
    canvasesWithCard(canvases, 'n').map((item) => item.id),
    ['two'],
  )
  assert.deepEqual(
    canvasesWithCard(canvases, 'nope', 'asset-1').map((item) => item.id),
    ['three'],
  )
  assert.deepEqual(canvasesWithWindow(canvases, 'a', 'absent'), [])
})

test('new terminals start below what the canvas holds, three to a row with the shared gap', () => {
  const sizes: Record<string, { width: number; height: number }> = {
    one: { width: 100, height: 60 },
    two: { width: 120, height: 80 },
    three: { width: 80, height: 40 },
    four: { width: 100, height: 60 },
  }
  let next = 0
  const placed = placeTerminalNodes(
    canvas('c', [terminal('t', 'a', 'w', 0, 10, 100, 60), note('n')]),
    [
      { sourceId: 'a', spaceId: 'space', windowId: 'one' },
      { sourceId: 'a', spaceId: 'space', windowId: 'two' },
      { sourceId: 'a', spaceId: 'space', windowId: 'three' },
      { sourceId: 'a', spaceId: 'space', windowId: 'four' },
    ],
    (item) => sizes[item.windowId]!,
    () => `id-${++next}`,
  )
  // The note ends lowest at y 200, so the first row starts 24 below it.
  assert.deepEqual(
    placed.map(({ id, windowId, x, y, width, height }) => ({ id, windowId, x, y, width, height })),
    [
      { id: 'id-1', windowId: 'one', x: 0, y: 224, width: 100, height: 60 },
      { id: 'id-2', windowId: 'two', x: 124, y: 224, width: 120, height: 80 },
      { id: 'id-3', windowId: 'three', x: 268, y: 224, width: 80, height: 40 },
      { id: 'id-4', windowId: 'four', x: 0, y: 328, width: 100, height: 60 },
    ],
  )
})

test('an empty canvas starts its terminals at the origin and asks for no node without items', () => {
  let calls = 0
  const placed = placeTerminalNodes(
    canvas('empty', []),
    [{ sourceId: 'a', spaceId: 'space', windowId: 'w' }],
    () => ({ width: 400, height: 300 }),
    () => `id-${++calls}`,
  )
  assert.deepEqual(placed, [
    {
      id: 'id-1',
      type: 'terminal',
      sourceId: 'a',
      spaceId: 'space',
      windowId: 'w',
      x: 0,
      y: 0,
      width: 400,
      height: 300,
    },
  ])
  assert.deepEqual(
    placeTerminalNodes(
      canvas('empty', []),
      [],
      () => ({ width: 400, height: 300 }),
      () => {
        throw new Error('no id is needed')
      },
    ),
    [],
  )
})
