import test from 'node:test'
import assert from 'node:assert/strict'
import { createFeatureHeader } from './feature-header.ts'

test('feature header keeps the newest page owner across overlapping mounts and unmounts', () => {
  const header = createFeatureHeader()
  const assets = Symbol('assets')
  const automation = Symbol('automation')

  header.set(assets, { title: 'Assets' })
  assert.equal(header.current.value?.title, 'Assets')

  header.set(automation, { title: 'Session 1', hideCounts: true })
  assert.equal(header.current.value?.title, 'Session 1')
  assert.equal(header.current.value?.hideCounts, true)

  // Unmounting the previous page must not clear the newer page's header.
  header.clear(assets)
  assert.equal(header.current.value?.title, 'Session 1')

  header.clear(automation)
  assert.equal(header.current.value, undefined)
})
