import test from 'node:test'
import assert from 'node:assert/strict'
import { dropDownHeightBounds } from './drop-down-height.ts'

test('a drop-down over a terminal snaps to cover it near the bottom and collapses near the top', () => {
  assert.deepEqual(dropDownHeightBounds(0.5, 600), { value: 0.5, collapse: false })
  assert.deepEqual(dropDownHeightBounds(0.95, 600), { value: 1, collapse: false })
  assert.equal(dropDownHeightBounds(0.02, 600).collapse, true)
  // Its content always keeps 96px; a short terminal is covered entirely.
  assert.deepEqual(dropDownHeightBounds(0.12, 600), { value: 0.16, collapse: false })
  assert.deepEqual(dropDownHeightBounds(0.5, 100), { value: 1, collapse: false })
})
