import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectScope } from 'vue'
import { uploadTarget, useUploadTarget } from './upload-target.ts'

function mountEditor(key: string) {
  const scope = effectScope()
  const isTarget = scope.run(() => useUploadTarget({ key, path: '' }, () => true))!
  return { isTarget, unmount: () => scope.stop() }
}

test('of two editors on one note only the last is the target, until it closes', () => {
  const card = mountEditor('one'),
    page = mountEditor('one'),
    other = mountEditor('two')
  assert.deepEqual([card.isTarget(), page.isTarget(), other.isTarget()], [false, true, true])
  page.unmount()
  assert.deepEqual([card.isTarget(), page.isTarget(), other.isTarget()], [true, false, true])
  card.unmount()
  assert.equal(uploadTarget({ key: 'one', path: '' }), undefined)
  other.unmount()
})
