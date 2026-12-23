import test from 'node:test'
import assert from 'node:assert/strict'
import { cardZoomKey, pruneCardZooms } from './card-zoom.ts'
import type { CanvasNode } from '../../api/types.ts'

test('a card keeps its zoom while any canvas shows it or an undo still holds it', () => {
  const key = cardZoomKey('instance', 'card'),
    foreign = cardZoomKey('other', 'card')
  const values = new Map([
    [key, '150'],
    [foreign, '120'],
  ])
  const storage = {
    get length() {
      return values.size
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => {
      values.delete(key)
    },
  } as Storage
  const note: CanvasNode = {
    id: 'card',
    type: 'note',
    title: '',
    content: '',
    color: 'yellow',
    x: 0,
    y: 0,
    width: 320,
    height: 240,
  }
  pruneCardZooms('instance', [{ id: 'canvas', name: 'Canvas', nodes: [note] }], storage)
  assert.equal(values.size, 2)
  pruneCardZooms('instance', [], storage, new Set([key]))
  assert.equal(values.size, 2)
  pruneCardZooms('instance', [], storage)
  assert.deepEqual([...values.keys()], [foreign])
})
