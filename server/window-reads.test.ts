import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Store } from './state.ts'
import { createTestConnection, createTestRuntime } from './test-runtime.ts'

test('window read times are ordered, survive restarts and leave with their window or connection', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-window-reads-')),
    path = join(dir, 'state.db')
  let store = new Store(path)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const runtime = createTestRuntime(store, createTestConnection(store)),
    otherRuntime = createTestRuntime(store, createTestConnection(store))
  const one = store.directory.register(runtime.id, 's', 'one', 'One'),
    two = store.directory.register(runtime.id, 's', 'two', 'Two'),
    otherOne = store.directory.register(otherRuntime.id, 's', 'one', 'Other')
  const revision = store.revision
  store.canvases.markWindowRead(one)
  store.canvases.markWindowRead(two)
  store.canvases.markWindowRead(otherOne)
  const reads = store.snapshot().windowReads
  assert.equal(store.revision, revision + 3, 'every read start publishes shared state')
  assert(
    reads[one]! < reads[two]! && reads[two]! < reads[otherOne]!,
    'reads keep their start order',
  )
  store.canvases.markWindowRead(randomUUID())
  assert.deepEqual(
    store.snapshot().windowReads,
    reads,
    'stale or removed connections cannot record reads',
  )

  store.close()
  store = new Store(path)
  assert.deepEqual(store.snapshot().windowReads, reads)
  store.directory.remove(one)
  store.canvases.markWindowRead(one)
  assert.deepEqual(
    store.snapshot().windowReads,
    {
      [two]: reads[two],
      [otherOne]: reads[otherOne],
    },
    'closing through Canvas removes the read and late focus reports cannot recreate it',
  )
  store.remove('runtime', runtime.id)
  assert.deepEqual(store.snapshot().windowReads, {
    [otherOne]: reads[otherOne],
  })
  store.canvases.markWindowRead(otherOne)
  assert(
    store.snapshot().windowReads[otherOne]! > reads[otherOne]!,
    'a new read start moves the window forward',
  )
})
