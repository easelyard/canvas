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
  const one = store.registerTerminal(runtime.id, 's', 'one', 'One'),
    two = store.registerTerminal(runtime.id, 's', 'two', 'Two'),
    otherOne = store.registerTerminal(otherRuntime.id, 's', 'one', 'Other')
  const revision = store.revision
  store.markWindowRead(one)
  store.markWindowRead(two)
  store.markWindowRead(otherOne)
  const reads = store.snapshot().windowReads
  assert.equal(store.revision, revision + 3, 'every read start publishes shared state')
  assert(
    reads[one]! < reads[two]! && reads[two]! < reads[otherOne]!,
    'reads keep their start order',
  )
  store.markWindowRead(randomUUID())
  assert.deepEqual(
    store.snapshot().windowReads,
    reads,
    'stale or removed connections cannot record reads',
  )

  store.close()
  store = new Store(path)
  assert.deepEqual(store.snapshot().windowReads, reads)
  store.removeTerminal(one)
  store.markWindowRead(one)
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
  store.markWindowRead(otherOne)
  assert(
    store.snapshot().windowReads[otherOne]! > reads[otherOne]!,
    'a new read start moves the window forward',
  )
})
