import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frameFits, showsCover } from './resize-cover.ts'

test('a frame fits only when its columns match and it has at least as many rows as the target', () => {
  const target = { cols: 150, rows: 40 }
  // Exact match and taller same-column frames (bottom rows align, extra top rows clip).
  assert.equal(frameFits({ cols: 150, rows: 40 }, target), true)
  assert.equal(frameFits({ cols: 150, rows: 48 }, target), true)
  // Fewer rows would leave an empty band at the top.
  assert.equal(frameFits({ cols: 150, rows: 35 }, target), false)
  // Different columns would wrap lines differently or leave blank space beside a portrait frame.
  assert.equal(frameFits({ cols: 45, rows: 42 }, target), false)
  assert.equal(frameFits({ cols: 160, rows: 40 }, target), false)
  // Maximized keyboard opening shrinks target rows (fits); closing grows target rows (covers).
  assert.equal(frameFits({ cols: 57, rows: 55 }, { cols: 57, rows: 35 }), true)
  assert.equal(frameFits({ cols: 57, rows: 35 }, { cols: 57, rows: 55 }), false)
})

test('the cover is over any painted terminal whose frame does not fit or while dragging', () => {
  const rest = {
    painted: true,
    appShowing: false,
    dragging: false,
    mismatch: false,
  }
  assert.equal(showsCover(rest), false)
  assert.equal(showsCover({ ...rest, dragging: true }), true)
  assert.equal(showsCover({ ...rest, mismatch: true }), true)
  // The loading panel and a captured app cover in its place; link state does not lift a mismatch cover.
  for (const other of [{ painted: false }, { appShowing: true }])
    assert.equal(showsCover({ ...rest, mismatch: true, ...other }), false)
})
