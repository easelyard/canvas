import test from 'node:test'
import assert from 'node:assert/strict'
import { assetUnread, claimAssetRead, forgetAssetRead, markAssetRead } from './asset-reads.ts'

// A read is a person's action at the revision it happened: the row clears at once, the server is
// told once, and a change after that reads as unread again until the person acts on it once more.

test('a read clears the revision it happened at and no later one', () => {
  const asset = { id: 'cva_2n4w8k7p1q3r', unread: true, updatedAt: 100 }
  assert.equal(assetUnread(asset), true)
  markAssetRead(asset.id, asset.updatedAt)
  assert.equal(assetUnread(asset), false)
  assert.equal(assetUnread({ ...asset, updatedAt: 101 }), true, 'a later change is unread')
  assert.equal(assetUnread({ ...asset, unread: false }), false, 'the server already says read')
})

test('a read without a revision marks nothing', () => {
  markAssetRead('cva_2n4w8k7p1q3s', undefined)
  assert.equal(assetUnread({ id: 'cva_2n4w8k7p1q3s', unread: true, updatedAt: 1 }), true)
})

test('each Asset and revision reaches the server once, and a failure lets it be said again', () => {
  assert.equal(claimAssetRead('cva_2n4w8k7p1q3t', 7), true)
  assert.equal(claimAssetRead('cva_2n4w8k7p1q3t', 7), false, 'another action on the same revision')
  assert.equal(claimAssetRead('cva_2n4w8k7p1q3t', 8), true, 'the next revision is its own read')
  forgetAssetRead('cva_2n4w8k7p1q3t', 8)
  assert.equal(claimAssetRead('cva_2n4w8k7p1q3t', 8), true, 'a failed mark is tried again')
})
