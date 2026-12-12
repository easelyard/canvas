import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Store, type Connection, type Runtime } from './state.ts'
import { testRuntimeId, testConnectionId } from './test-ids.ts'

test('window read times are ordered, survive restarts and leave with their window or connection', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-window-reads-')),
    path = join(dir, 'state.db')
  let store = new Store(path)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const connection = store.put<Connection>('connection', {
      id: testConnectionId(),
      name: 'A',
      transport: 'local',
    }),
    other = store.put<Connection>('connection', {
      id: testConnectionId(),
      name: 'B',
      transport: 'local',
    })
  const runtime = store.put<Runtime>('runtime', {
      id: testRuntimeId(),
      connectionId: connection.id,
      name: 'herdr',
      runtime: 'herdr',
    }),
    otherRuntime = store.put<Runtime>('runtime', {
      id: testRuntimeId(),
      connectionId: other.id,
      name: 'herdr',
      runtime: 'herdr',
    })
  const key = (runtime: Runtime, windowId: string) => `${runtime.id}/${windowId}`
  const revision = store.revision
  store.markWindowRead(store.requireRuntime(runtime.id).runtime, 'one')
  store.markWindowRead(store.requireRuntime(runtime.id).runtime, 'two')
  store.markWindowRead(store.requireRuntime(otherRuntime.id).runtime, 'one')
  const reads = store.snapshot().windowReads
  assert.equal(store.revision, revision + 3, 'every read start publishes shared state')
  assert(
    reads[key(runtime, 'one')]! < reads[key(runtime, 'two')]! &&
      reads[key(runtime, 'two')]! < reads[key(otherRuntime, 'one')]!,
    'reads keep their start order',
  )
  store.markWindowRead(
    { ...store.requireRuntime(runtime.id).runtime, herdrSocket: '/replaced/herdr.sock' },
    'one',
  )
  store.markWindowRead({ ...store.requireRuntime(runtime.id).runtime, id: randomUUID() }, 'one')
  assert.deepEqual(
    store.snapshot().windowReads,
    reads,
    'stale or removed connections cannot record reads',
  )

  store.close()
  store = new Store(path)
  assert.deepEqual(store.snapshot().windowReads, reads)
  store.removeWindowReferences(store.requireRuntime(runtime.id).runtime, ['one'])
  store.markWindowRead(store.requireRuntime(runtime.id).runtime, 'one')
  assert.deepEqual(
    store.snapshot().windowReads,
    {
      [key(runtime, 'two')]: reads[key(runtime, 'two')],
      [key(otherRuntime, 'one')]: reads[key(otherRuntime, 'one')],
    },
    'closing through Canvas removes the read and late focus reports cannot recreate it',
  )
  store.remove('runtime', runtime.id)
  assert.deepEqual(store.snapshot().windowReads, {
    [key(otherRuntime, 'one')]: reads[key(otherRuntime, 'one')],
  })
  store.markWindowRead(store.requireRuntime(otherRuntime.id).runtime, 'one')
  assert(
    store.snapshot().windowReads[key(otherRuntime, 'one')]! > reads[key(otherRuntime, 'one')]!,
    'a new read start moves the window forward',
  )
})
