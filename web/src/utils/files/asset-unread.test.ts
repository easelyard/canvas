import test from 'node:test'
import assert from 'node:assert/strict'
import { readMark, unreadAfterRead } from './asset-unread.ts'

test('a row is unread until this browser opens that revision', () => {
  const asset = { id: 'cva_2n4w8k7p1q3r', unread: true, updatedAt: 100 }
  assert.equal(unreadAfterRead(asset, new Map()), true)
  const marks = readMark(new Map(), asset.id, asset.updatedAt)
  assert.equal(unreadAfterRead(asset, marks), false)
  assert.equal(
    unreadAfterRead({ ...asset, updatedAt: 101 }, marks),
    true,
    'a later change is unread',
  )
  assert.equal(unreadAfterRead({ ...asset, unread: false }, marks), false)
  assert.equal(readMark(marks, asset.id, asset.updatedAt), marks, 'reading again changes nothing')
})
