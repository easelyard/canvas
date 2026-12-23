import test from 'node:test'
import assert from 'node:assert/strict'
import { minimapEdge } from './minimap-edge.ts'

// A square viewBox in a map twice as wide shows 50 more units on its left and right.
const viewBox = { x: 0, y: 0, width: 100, height: 100 }
const map = { width: 200, height: 100 }
const region = (x: number, y: number, width = 10, height = 10) => ({ x, y, width, height })

test('a region in view, or partly in view, needs no pointer', () => {
  assert.equal(minimapEdge(viewBox, map, region(40, 40)), '')
  assert.equal(minimapEdge(viewBox, map, region(-45, 40)), '', 'the space beside the viewBox')
  assert.equal(minimapEdge(viewBox, map, region(145, 40)), '')
})

test('a region that covers the map dims its whole edge', () => {
  assert.match(minimapEdge(viewBox, map, region(-60, -10, 220, 120)), /^linear-gradient/)
})

test('a region outside is pointed to on the edge nearest to it', () => {
  const at = (x: number, y: number) =>
    minimapEdge(viewBox, map, region(x, y))
      .match(/at (.+?)% (.+?)%/)
      ?.slice(1)
      .map(Number)
  assert.deepEqual(at(245, 45), [100, 50])
  assert.deepEqual(at(-155, 45), [0, 50])
  assert.deepEqual(at(45, -105), [50, 0])
  assert.deepEqual(at(245, 145), [100, 100])
})
