import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, type Connection, type Runtime, type RuntimeConnection } from './state.ts'
import { CompletionReads } from './completion-reads.ts'
import type { WindowMetadata } from '../shared/window-metadata.ts'
import type { RuntimeSnapshot } from './runtimes.ts'
import { connectionRuntime } from './state.ts'
const connection: Connection = { id: 'cvr_000000000001', name: 'Connection', transport: 'local' }
const runtime: Runtime = {
  id: 'cvu_000000000001',
  connectionId: connection.id,
  name: 'herdr',
  runtime: 'herdr',
}
const connectionView = (current = connection, currentRuntime = runtime): RuntimeConnection =>
  connectionRuntime(current, currentRuntime)
function completed(sequence = 3, bootId = 'boot'): WindowMetadata {
  return {
    id: 'window',
    name: 'Window',
    bootId,
    status: 'done',
    panes: [
      {
        id: 'left',
        name: 'Left',
        active: true,
        status: 'done',
        stateSequence: sequence,
        completion: { bootId, sequence },
      },
      {
        id: 'right',
        name: 'Right',
        active: false,
        status: 'done',
        stateSequence: 9,
        completion: { bootId, sequence: 9 },
      },
    ],
  }
}
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'canvas-completion-')),
    path = join(root, 'state.db')
  const store = new Store(path)
  store.put('connection', connection)
  store.put('runtime', runtime)
  t.after(() => {
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { store, reads: new CompletionReads(store), path }
}

test('read watermarks are pane-specific, idempotent, shared, and reject old/future completions', (t) => {
  const { reads } = fixture(t),
    first = completed()
  assert.equal(
    reads.observe(connectionView(), first).panes[0]!.status,
    'done',
    'initial completion remains unread',
  )
  assert(reads.acknowledge(connectionView(), 'window', 'left', first.panes[0]!.completion))
  const view = reads.project(connectionView(), first)
  assert.equal(view.panes[0]!.status, 'idle')
  assert.equal(view.panes[1]!.status, 'done')
  assert.equal(view.status, 'done')
  assert(!reads.acknowledge(connectionView(), 'window', 'left', first.panes[0]!.completion))
  const later = completed(5)
  reads.observe(connectionView(), later)
  assert.equal(reads.project(connectionView(), later).panes[0]!.status, 'done')
  assert(!reads.acknowledge(connectionView(), 'window', 'left', first.panes[0]!.completion))
  assert(!reads.acknowledge(connectionView(), 'window', 'left', { bootId: 'boot', sequence: 6 }))
  assert(!reads.acknowledge(connectionView(), 'other', 'left', later.panes[0]!.completion))
})

test('read state survives Canvas restart but not herdr reboot or connection connection replacement', (t) => {
  const { store, reads, path } = fixture(t),
    window = completed(),
    originalRuntime = connectionView()
  reads.observe(originalRuntime, window)
  reads.acknowledge(originalRuntime, 'window', 'left', window.panes[0]!.completion)
  const reopened = new Store(path),
    afterRestart = new CompletionReads(reopened)
  try {
    assert.notEqual(reopened.instanceId, store.instanceId)
    assert.equal(afterRestart.observe(originalRuntime, window).panes[0]!.status, 'idle')
    assert.equal(
      afterRestart.observe(originalRuntime, completed(3, 'new-boot')).panes[0]!.status,
      'done',
    )
    const replacementRuntime = { ...originalRuntime, herdrSession: 'another' }
    reopened.updateRuntime({ ...runtime, herdrSession: 'another' })
    assert(
      !afterRestart.acknowledge(originalRuntime, 'window', 'left', window.panes[0]!.completion),
    )
    assert.equal(afterRestart.observe(replacementRuntime, window).panes[0]!.status, 'done')
  } finally {
    reopened.close()
  }
})

test('poll projection cannot revive read completion or overwrite a newer native transition', (t) => {
  const { reads } = fixture(t),
    window = completed(),
    runtime = connectionView()
  reads.observe(runtime, window)
  reads.acknowledge(runtime, 'window', 'left', window.panes[0]!.completion)
  const resource: RuntimeSnapshot = {
    id: runtime.id,
    name: runtime.name,
    runtime: runtime.runtime,
    readAt: 0,
    readSequence: 0,
    status: 'online',
    spaces: [{ id: 'space', name: 'Space', terminals: [window] }],
  }
  assert.equal(
    reads.projectTopology(runtime, resource).spaces[0]!.terminals[0]!.panes[0]!.status,
    'idle',
  )
  const newer = structuredClone(resource)
  newer.spaces[0]!.terminals[0]!.panes[0] = {
    id: 'left',
    name: 'Left',
    active: true,
    status: 'working',
    stateSequence: 4,
  }
  assert.equal(
    reads.projectTopology(runtime, newer).spaces[0]!.terminals[0]!.panes[0]!.status,
    'working',
  )
  const offline = { ...resource, status: 'offline' as const }
  assert.equal(reads.projectTopology(runtime, offline), offline)
  assert.equal(
    reads.project(runtime, window).panes[0]!.status,
    'idle',
    'transient offline does not clear reads',
  )
})

test('only the full connection snapshot prunes pane reads; window updates and renaming preserve them', (t) => {
  const { store, reads } = fixture(t),
    window = completed(),
    owner = {},
    runtime = connectionView()
  reads.observeSnapshot(runtime, [window], { bootId: 'boot', revision: 1 }, owner)
  reads.acknowledge(runtime, 'window', 'left', window.panes[0]!.completion)
  reads.acknowledge(runtime, 'window', 'right', window.panes[1]!.completion)
  const renamed = { ...runtime, connectionName: 'Renamed' }
  store.put('connection', { ...connection, name: 'Renamed' })
  assert.equal(reads.project(renamed, window).status, 'idle')
  const remaining = { ...window, panes: window.panes.slice(1) }
  reads.observe(renamed, remaining)
  assert.deepEqual(
    store.get<{ read: Record<string, number> }>('completion-read', runtime.id)!.read,
    { left: 3, right: 9 },
    'a partial update cannot distinguish a move from deletion',
  )
  reads.observeSnapshot(renamed, [remaining], { bootId: 'boot', revision: 2 }, owner)
  assert.deepEqual(
    store.get<{ read: Record<string, number> }>('completion-read', runtime.id)!.read,
    { right: 9 },
  )
  reads.removeWindow(renamed, 'window')
  assert.equal(
    reads.completion(renamed, 'right'),
    undefined,
    'window retirement removes its live index',
  )
  assert.deepEqual(
    store.get<{ read: Record<string, number> }>('completion-read', runtime.id)!.read,
    { right: 9 },
    'the pane may have moved to a different window',
  )
  reads.observeSnapshot(renamed, [], { bootId: 'boot', revision: 3 }, owner)
  assert.deepEqual(
    store.get<{ read: Record<string, number> }>('completion-read', runtime.id)!.read,
    {},
  )
  store.remove('runtime', runtime.id)
  assert.equal(store.get('completion-read', runtime.id), undefined)
})

for (const order of [
  'connection-first',
  'destination-first',
  'connection-window-removed',
] as const) {
  test(`moving a read pane preserves its watermark (${order})`, (t) => {
    const { store, reads } = fixture(t),
      first = completed(),
      owner = {},
      runtime = connectionView()
    const destination: WindowMetadata = {
      ...first,
      id: 'destination',
      panes: [{ id: 'other', name: 'Other', active: true, status: 'working', stateSequence: 4 }],
    }
    const original =
      order === 'connection-window-removed' ? { ...first, panes: first.panes.slice(0, 1) } : first
    reads.observeSnapshot(runtime, [original, destination], { bootId: 'boot', revision: 1 }, owner)
    assert(reads.acknowledge(runtime, original.id, 'left', first.panes[0]!.completion))
    const before = store.get('completion-read', runtime.id),
      revision = store.revision
    const moved = { ...destination, panes: [...destination.panes, first.panes[0]!] }
    const remaining = { ...first, panes: first.panes.slice(1) }
    const windows =
      order === 'connection-first'
        ? [remaining, moved]
        : order === 'destination-first'
          ? [moved, remaining]
          : [moved]
    if (order === 'connection-window-removed') reads.removeWindow(runtime, original.id)
    reads.observeSnapshot(runtime, windows, { bootId: 'boot', revision: 2 }, owner)
    assert.equal(reads.project(runtime, moved).panes[1]!.status, 'idle')
    assert.equal(reads.completion(runtime, 'left')?.windowId, destination.id)
    assert(
      !reads.acknowledge(runtime, destination.id, 'left', first.panes[0]!.completion),
      'moving a pane does not create another unread completion',
    )
    assert.deepEqual(store.get('completion-read', runtime.id), before)
    assert.equal(store.revision, revision, 'a move does not rewrite durable watermarks')
  })
}

test('native projection revisions are local to the intake owner; pane transitions never regress on handoff', (t) => {
  const { reads } = fixture(t),
    runtime = connectionView(),
    firstOwner = {},
    nextOwner = {}
  reads.observeSnapshot(runtime, [completed(10)], { bootId: 'boot', revision: 100 }, firstOwner)
  reads.observeSnapshot(runtime, [completed(11)], { bootId: 'boot', revision: 2 }, nextOwner)
  assert.equal(reads.completion(runtime, 'left')?.completion.sequence, 11)
  reads.observeSnapshot(runtime, [completed(9)], { bootId: 'boot', revision: 3 }, nextOwner)
  assert.equal(
    reads.completion(runtime, 'left')?.completion.sequence,
    11,
    'pane sequence protects owner handoff from stale cache',
  )
  // A connection carries one server generation: a snapshot from another is overtaken, both ways.
  reads.observeSnapshot(
    runtime,
    [completed(1, 'new-boot')],
    { bootId: 'new-boot', revision: 1 },
    {},
  )
  assert.equal(
    reads.completion(runtime, 'left')?.completion.bootId,
    'boot',
    'another generation cannot enter a live connection',
  )
  reads.observeSnapshot(runtime, [completed(99)], { bootId: 'boot', revision: 999 }, firstOwner)
  assert.equal(reads.completion(runtime, 'left')?.completion.sequence, 99)
  // A server that starts again drops the connection; the generation after it is taken up afresh.
  reads.disconnected(runtime.id)
  reads.observeSnapshot(
    runtime,
    [completed(1, 'new-boot')],
    { bootId: 'new-boot', revision: 1 },
    {},
  )
  assert.equal(
    reads.completion(runtime, 'left')?.completion.bootId,
    'new-boot',
    'a new connection takes in the generation it carries',
  )
  reads.observeSnapshot(runtime, [completed(99)], { bootId: 'boot', revision: 999 }, firstOwner)
  assert.equal(
    reads.completion(runtime, 'left')?.completion.bootId,
    'new-boot',
    'an old generation cannot revive after the connection dropped',
  )
})

test('last endpoint disconnect retires live projection authority without deleting durable reads', (t) => {
  const { reads, store } = fixture(t),
    runtime = connectionView(),
    window = completed()
  reads.observe(runtime, window)
  reads.acknowledge(runtime, 'window', 'left', window.panes[0]!.completion)
  reads.disconnected(runtime.id)
  const resource: RuntimeSnapshot = {
    id: runtime.id,
    name: runtime.name,
    runtime: runtime.runtime,
    readAt: 0,
    readSequence: 0,
    status: 'online',
    spaces: [{ id: 'space', name: 'Space', terminals: [window] }],
  }
  assert.equal(reads.projectTopology(runtime, resource), resource)
  assert(store.get('completion-read', runtime.id))
  assert.equal(
    reads.observe(runtime, window).panes[0]!.status,
    'idle',
    'same boot restores its persisted reads',
  )
  assert.equal(
    reads.observe(runtime, completed(3, 'replacement')).panes[0]!.status,
    'done',
    'new boot cannot reuse old read authority',
  )
})

test('initial idle without completion evidence is never guessed from its nonzero sequence', (t) => {
  const { store, reads } = fixture(t)
  const native = completed()
  const idle = {
    ...native,
    panes: native.panes.map(({ completion, ...pane }) => ({ ...pane, status: 'idle' as const })),
  }
  assert(
    reads
      .observe(connectionView(), idle)
      .panes.every((pane) => !pane.completion && pane.status === 'idle'),
  )
  assert.equal(store.get('completion-read', connection.id), undefined)
})

test('native read labels remain authoritative through reads, unread changes and resource polling', (t) => {
  const { store, reads } = fixture(t),
    nativeConnection: Connection = { ...connection, name: 'Core' },
    nativeRuntime: Runtime = { ...runtime, name: 'Core', runtime: 'hc' },
    nativeSource = connectionRuntime(nativeConnection, nativeRuntime)
  store.put('connection', nativeConnection)
  store.updateRuntime(nativeRuntime)
  const unread: WindowMetadata = { ...completed(), readAuthority: 'native' }
  assert.equal(reads.observe(nativeSource, unread), unread)
  assert.equal(reads.completion(nativeSource, 'left')?.completion.sequence, 3)
  assert.equal(
    reads.acknowledge(nativeSource, 'window', 'left', unread.panes[0]!.completion),
    false,
  )
  assert.equal(store.get('completion-read', connection.id), undefined)
  const seen: WindowMetadata = {
    ...unread,
    status: 'idle',
    panes: unread.panes.map((pane) => ({ ...pane, status: 'idle' })),
  }
  assert.equal(reads.observe(nativeSource, seen).status, 'idle')
  assert.equal(
    reads.project(nativeSource, unread).status,
    'done',
    'upstream mark unread is preserved',
  )
  const resource: RuntimeSnapshot = {
    id: nativeRuntime.id,
    name: nativeRuntime.name,
    runtime: nativeRuntime.runtime,
    readAt: 0,
    readSequence: 0,
    status: 'online',
    spaces: [{ id: 'space', name: 'Space', terminals: [unread] }],
  }
  assert.equal(
    reads.projectTopology(nativeSource, resource),
    resource,
    'fresh labels win over cached rendered views',
  )
})
