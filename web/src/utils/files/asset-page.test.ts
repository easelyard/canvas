import test from 'node:test'
import assert from 'node:assert/strict'
import { assetPageParams } from './asset-page.ts'

test('a timeline query names only what narrows it, as the server reads it', () => {
  assert.equal(
    assetPageParams({ order: 'created', size: 50, page: 1 }).toString(),
    'order=created&size=50&page=1',
  )
  assert.equal(
    assetPageParams({
      order: 'updated',
      size: 15,
      page: 2,
      window: { runtimeId: 'runtime', windowId: 'w' },
      provenance: 'recording',
    }).toString(),
    'order=updated&size=15&page=2&runtimeId=runtime&windowId=w&provenance=recording',
  )
})
