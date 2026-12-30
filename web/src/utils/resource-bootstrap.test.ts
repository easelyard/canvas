import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createResourceBootstrapper, type StartupResource } from './resource-bootstrap.ts'

test('aggregates progress across startup resources, tracks cold download state, and retries only incomplete ones', async () => {
  let secondFails = true
  let firstCalls = 0
  let secondCalls = 0

  const resources: StartupResource[] = [
    {
      id: 'font',
      totalCount: 4,
      totalBytes: 1000,
      isWarm: async () => false,
      async load(onProgress) {
        firstCalls++
        onProgress({ loadedCount: 2, totalCount: 4, loadedBytes: 500, totalBytes: 1000 })
        onProgress({ loadedCount: 4, totalCount: 4, loadedBytes: 1000, totalBytes: 1000 })
      },
    },
    {
      id: 'wasm',
      totalCount: 1,
      totalBytes: 500,
      isWarm: async () => true,
      async load(onProgress) {
        secondCalls++
        onProgress({ loadedCount: 0, totalCount: 1, loadedBytes: 250, totalBytes: 500 })
        if (secondFails) throw new Error('network error')
        onProgress({ loadedCount: 1, totalCount: 1, loadedBytes: 500, totalBytes: 500 })
      },
    },
  ]

  const bootstrap = createResourceBootstrapper(resources)
  assert.equal(bootstrap.ready.value, false)
  assert.equal(bootstrap.warm.value, null)
  assert.equal(bootstrap.downloading.value, false)
  assert.equal(bootstrap.totalCount.value, 5)
  assert.equal(bootstrap.totalBytes.value, 1500)

  bootstrap.start()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(bootstrap.ready.value, false)
  assert.equal(bootstrap.warm.value, false)
  assert.equal(bootstrap.downloading.value, true)
  assert.equal(bootstrap.loading.value, false)
  assert.equal(bootstrap.error.value, 'network error')
  assert.equal(bootstrap.loadedCount.value, 4)
  assert.equal(bootstrap.loadedBytes.value, 1250)

  secondFails = false
  bootstrap.retry()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(bootstrap.ready.value, true)
  assert.equal(bootstrap.downloading.value, false)
  assert.equal(bootstrap.loading.value, false)
  assert.equal(bootstrap.error.value, '')
  assert.equal(bootstrap.loadedCount.value, 5)
  assert.equal(bootstrap.loadedBytes.value, 1500)
  assert.equal(firstCalls, 1)
  assert.equal(secondCalls, 2)
})

test('marks startup resources warm when all probes hit cache and never enters downloading state', async () => {
  const gate = Promise.withResolvers<void>()
  const bootstrap = createResourceBootstrapper([
    {
      id: 'font',
      totalCount: 4,
      totalBytes: 1000,
      isWarm: async () => true,
      load: () => gate.promise,
    },
  ])

  bootstrap.start()
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(bootstrap.warm.value, true)
  assert.equal(bootstrap.downloading.value, false)
  assert.equal(bootstrap.ready.value, false)

  gate.resolve()
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(bootstrap.ready.value, true)
  assert.equal(bootstrap.warm.value, true)
  assert.equal(bootstrap.downloading.value, false)
})

test('waits for all sibling loads to settle before exposing retry after a partial failure', async () => {
  const slow = Promise.withResolvers<void>()
  let slowCalls = 0
  let failFast = true
  const bootstrap = createResourceBootstrapper([
    {
      id: 'slow',
      totalCount: 1,
      totalBytes: 100,
      load: async () => {
        slowCalls++
        await slow.promise
      },
    },
    {
      id: 'fast',
      totalCount: 1,
      totalBytes: 100,
      load: async () => {
        if (failFast) throw new Error('fast failed')
      },
    },
  ])

  bootstrap.start()
  await new Promise((resolve) => setTimeout(resolve, 10))
  // Still waiting for sibling slow resource, so calling retry does not start a second slow load.
  assert.equal(bootstrap.loading.value, true)
  bootstrap.retry()
  assert.equal(slowCalls, 1)

  slow.resolve()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(bootstrap.loading.value, false)
  assert.equal(bootstrap.error.value, 'fast failed')

  failFast = false
  bootstrap.retry()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(bootstrap.ready.value, true)
  assert.equal(slowCalls, 1, 'completed slow sibling is not reloaded on retry')
})
