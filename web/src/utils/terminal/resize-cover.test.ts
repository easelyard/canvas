import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tallEnough, showsCover } from './resize-cover.ts'

test('a frame fits matching columns with at most two rows missing at the top', () => {
  const target = { cols: 150, rows: 40 }
  assert.equal(tallEnough(target, target), true)
  assert.equal(tallEnough({ cols: 150, rows: 48 }, target), true)
  assert.equal(tallEnough({ cols: 150, rows: 38 }, target), true)
  assert.equal(tallEnough({ cols: 150, rows: 37 }, target), false)
  assert.equal(tallEnough({ cols: 149, rows: 40 }, target), false)
  assert.equal(tallEnough({ cols: 151, rows: 40 }, target), false)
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
