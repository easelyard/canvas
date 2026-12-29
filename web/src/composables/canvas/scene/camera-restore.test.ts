import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectScope, nextTick, ref } from 'vue'
import { emptyGraphRestoreAction, watchCameraDiscovery } from './camera-restore.ts'

test('empty graph defers camera restore until every runtime has reported, then settles', () => {
  assert.equal(emptyGraphRestoreAction(false), 'defer')
  assert.equal(emptyGraphRestoreAction(true), 'settle')
})

test('watchCameraDiscovery restores on topologyLoaded and settles pending empty canvases on discovered', async (t) => {
  const topologyLoaded = ref(false)
  const discovered = ref(false)
  const hasRequest = ref(true)
  const restoring = ref(false)
  let restores = 0

  const scope = effectScope()
  t.after(() => scope.stop())
  scope.run(() =>
    watchCameraDiscovery({
      topologyLoaded: () => topologyLoaded.value,
      discovered: () => discovered.value,
      hasRequest: () => hasRequest.value,
      restoring: () => restoring.value,
      restore: () => {
        restores++
      },
    }),
  )

  topologyLoaded.value = true
  await nextTick()
  assert.equal(restores, 1)

  // While request is still pending (deferred because graph was empty), discovered triggers settle.
  discovered.value = true
  await nextTick()
  assert.equal(restores, 2)

  // When request was already settled (e.g. cards mounted earlier), discovered does not re-restore.
  discovered.value = false
  await nextTick()
  hasRequest.value = false
  discovered.value = true
  await nextTick()
  assert.equal(restores, 2)

  // When a restore is already in progress, discovered does not start a duplicate restore.
  discovered.value = false
  await nextTick()
  hasRequest.value = true
  restoring.value = true
  discovered.value = true
  await nextTick()
  assert.equal(restores, 2)
})
