import test from 'node:test'
import assert from 'node:assert/strict'
import {
  instanceBuild,
  observeInstanceBuild,
  staleInstanceBuild,
  forgetInstanceBuild,
} from './instance-builds.ts'

test('observed versions remain attached to the responding instance and address', () => {
  const one = { id: 'one', base: 'https://one.example/canvas/' },
    two = { id: 'two', base: 'https://two.example/' }
  const build = { version: '1.2.3', revision: 'a'.repeat(40), dirty: false }
  observeInstanceBuild(one, build)
  assert.deepEqual(instanceBuild(one)?.build, build)
  assert.equal(instanceBuild(two), undefined)
  assert.equal(instanceBuild({ ...one, base: two.base }), undefined)
  staleInstanceBuild(one)
  assert.equal(instanceBuild(one)?.fresh, false)
  assert.equal(instanceBuild(one)?.build.revision, build.revision)
  observeInstanceBuild(one, { ...build, revision: 'b'.repeat(40) })
  assert.equal(instanceBuild(one)?.fresh, true)
  forgetInstanceBuild(one.id)
  assert.equal(instanceBuild(one), undefined)
})
