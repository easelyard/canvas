import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import type { RuntimeListing, RuntimeResource } from './runtimes.ts'
import type { FollowListener } from './runtime-follow.ts'
import { ConnectionOffline } from './connect.ts'
import { ConnectionWatchers } from './connection-watchers.ts'
import { Store, type Canvas, type Connection, type RuntimeConnection } from './state.ts'
import { testConnectionId } from './test-ids.ts'

function fixture(t: TestContext) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const connection = store.put<Connection>('connection', {
    id: testConnectionId(),
    name: 'One',
    transport: 'local',
  })
  const runtimes = [
    store.createRuntime({ connectionId: connection.id, name: 'Herdr', runtime: 'herdr' }),
    store.createRuntime({ connectionId: connection.id, name: 'Core', runtime: 'hc' }),
  ]
  const follows: {
    connection: RuntimeConnection
    listener: FollowListener<RuntimeListing>
    refreshed: number
    ended: boolean
  }[] = []
  const watchers = new ConnectionWatchers({
    store,
    follow(connection, listener) {
      const follow = { connection, listener, refreshed: 0, ended: false }
      follows.push(follow)
      return {
        refresh: () => follow.refreshed++,
        get closed() {
          return follow.ended
        },
        [Symbol.dispose]() {
          follow.ended = true
        },
      }
    },
    project: (_connection, resource) => resource,
    graceMs: 30,
  })
  const pushed: RuntimeResource[] = []
  watchers.changes.subscribe((resource) => pushed.push(resource))
  t.after(() => watchers[Symbol.dispose]())
  return { store, connection, runtimes, follows, watchers, pushed }
}
const listing = (name: string): RuntimeListing => ({ spaces: [{ id: 'space', name, windows: [] }] })

test('runtimes are watched only while a browser listens, and a little longer', async (t) => {
  const f = fixture(t)
  f.watchers.sync()
  assert.equal(f.follows.length, 0)
  const first = f.watchers.view()
  assert.equal(f.follows.length, 2)
  first[Symbol.dispose]()
  await sleep(5)
  assert.equal(f.follows[0]!.ended, false)
  const second = f.watchers.view()
  await sleep(50)
  assert.equal(f.follows.length, 2, 'a browser back in time keeps the watches')
  assert.equal(f.follows[0]!.ended, false)
  second[Symbol.dispose]()
  await sleep(50)
  assert.equal(f.follows[0]!.ended, true)
})

test('only a listing that differs is pushed; a new browser refreshes each runtime', (t) => {
  const f = fixture(t)
  f.watchers.view()
  const herdr = f.follows[0]!
  herdr.listener.snapshot(listing('a'), { at: 1, sequence: 1 })
  herdr.listener.snapshot(listing('a'), { at: 2, sequence: 2 })
  assert.equal(f.pushed.length, 1)
  f.watchers.view()
  assert.equal(herdr.refreshed, 1)
  assert.equal(f.follows[1]!.refreshed, 1)
  herdr.listener.snapshot(listing('a'), { at: 3, sequence: 3 })
  assert.equal(f.pushed.length, 2)
})

test('a runtime failure and a disconnected machine each publish once', (t) => {
  const f = fixture(t)
  f.watchers.view()
  const { listener } = f.follows[0]!
  listener.snapshot(listing('a'), { at: 4, sequence: 4 })
  listener.failed(new Error('unreachable'))
  listener.failed(new Error('unreachable'))
  listener.failed(new ConnectionOffline())
  assert.deepEqual(
    f.pushed.map((resource) => resource.status),
    ['online', 'offline', 'disconnected'],
  )
  listener.snapshot(listing('a'), { at: 5, sequence: 5 })
  assert.equal(f.pushed.at(-1)!.status, 'online')
})

test('connection edits refresh its runtimes; runtime edits replace only that runtime', (t) => {
  const f = fixture(t)
  f.watchers.view()
  f.store.put('connection', { ...f.connection, name: 'Two' })
  f.watchers.sync()
  assert.equal(f.follows.length, 2)
  assert.deepEqual(
    f.follows.map((follow) => follow.refreshed),
    [1, 1],
  )

  f.store.updateRuntime({ ...f.runtimes[0]!, name: 'Renamed' })
  f.watchers.sync()
  assert.equal(f.follows.length, 2, 'a rename keeps both watches')
  assert.equal(f.follows[0]!.refreshed, 2)

  f.store.updateRuntime({ ...f.runtimes[0]!, runtime: 'hc' })
  f.watchers.sync()
  assert.equal(f.follows[0]!.ended, true)
  assert.equal(f.follows[1]!.ended, false)
  assert.equal(f.follows.length, 3)
  f.follows[0]!.listener.snapshot(listing('late'), { at: 6, sequence: 6 })
  assert.equal(f.pushed.length, 0, 'a replaced runtime says nothing more')

  f.store.remove('runtime', f.runtimes[1]!.id)
  f.watchers.sync()
  assert.equal(f.follows[1]!.ended, true)
})

test('online snapshots prune missing references only for the endpoint and state read', (t) => {
  const f = fixture(t),
    runtime = f.runtimes[0]!
  const canvas = () => f.store.get<Canvas>('canvas', 'windows')!
  const terminal = (windowId: string) => f.store.terminalId(runtime.id, windowId)
  f.store.put<Canvas>('canvas', {
    id: 'windows',
    name: 'Windows',
    nodes: ['closed', 'offline', 'added', 'replaced'].map((windowId) => ({
      id: terminal(windowId),
      type: 'terminal' as const,
      runtimeId: runtime.id,
      spaceId: 'space',
      windowId,
      x: 0,
      y: 0,
      width: 480,
      height: 302,
    })),
  })
  f.watchers.view()
  const original = f.follows[0]!
  const present = (windows: string[]) => ({
    spaces: [
      {
        id: 'space',
        name: 'Space',
        windows: windows.map((id) => ({ id, name: id, status: 'idle' as const, panes: [] })),
      },
    ],
  })
  original.listener.reading?.({ at: 1, sequence: 1 })
  original.listener.snapshot(present(['offline', 'added', 'replaced']), { at: 2, sequence: 2 })
  assert.deepEqual(
    canvas().nodes.map((node) => node.type === 'terminal' && node.windowId),
    ['offline', 'added', 'replaced'],
  )

  original.listener.reading?.({ at: 3, sequence: 3 })
  original.listener.failed(new Error('unreachable'))
  assert.deepEqual(
    canvas().nodes.map((node) => node.type === 'terminal' && node.windowId),
    ['offline', 'added', 'replaced'],
  )

  original.listener.reading?.({ at: 4, sequence: 4 })
  f.store.put('canvas', {
    ...canvas(),
    nodes: [
      ...canvas().nodes,
      { ...canvas().nodes[0]!, id: terminal('added-during-read'), windowId: 'added-during-read' },
    ],
  })
  original.listener.snapshot(present([]), { at: 5, sequence: 5 })
  assert.deepEqual(
    canvas().nodes.map((node) => node.type === 'terminal' && node.windowId),
    ['offline', 'added', 'replaced', 'added-during-read'],
  )
  assert.equal(original.refreshed, 1, 'a changed store schedules a fresh native snapshot')
  original.listener.reading?.({ at: 6, sequence: 6 })
  original.listener.snapshot(present([]), { at: 7, sequence: 7 })
  assert.deepEqual(canvas().nodes, [])

  f.store.put('canvas', {
    ...canvas(),
    nodes: [
      {
        id: terminal('replacement-window'),
        type: 'terminal',
        runtimeId: runtime.id,
        spaceId: 'space',
        windowId: 'replacement-window',
        x: 0,
        y: 0,
        width: 480,
        height: 302,
      },
    ],
  })
  const replacementId = terminal('replacement-window')
  const oldEndpoint = f.store.requireRuntime(runtime.id).runtime
  const replacement = { ...runtime, herdrSession: 'replacement' }
  f.store.updateRuntime(replacement)
  f.watchers.sync()
  original.listener.snapshot(present([]), { at: 8, sequence: 8 })
  assert.equal(
    canvas().nodes[0]?.id,
    replacementId,
    'the old endpoint cannot prune its replacement',
  )
  assert.equal(
    f.store.reconcileWindowReferences(oldEndpoint, new Map(), f.store.revision),
    false,
    'the store rejects cleanup from a replaced endpoint even at the current revision',
  )
  assert.equal(canvas().nodes[0]?.id, replacementId)
  const current = f.follows.at(-1)!
  current.listener.reading?.({ at: 9, sequence: 9 })
  current.listener.snapshot(present(['replacement-window']), { at: 10, sequence: 10 })
  assert.equal(f.store.terminal(replacementId), undefined)
  assert.equal(canvas().nodes[0]?.id, terminal('replacement-window'))
  current.listener.reading?.({ at: 11, sequence: 11 })
  current.listener.snapshot(present([]), { at: 12, sequence: 12 })
  assert.deepEqual(canvas().nodes, [])
})

test('a listing a browser read for itself that differs from the push has the next reading sent', (t) => {
  const f = fixture(t)
  f.watchers.view()
  const follow = f.follows[0]!
  follow.listener.snapshot(listing('a'), { at: 10, sequence: 10 })
  const pushed = f.pushed.at(-1)!
  const refreshed = follow.refreshed
  f.watchers.answered({ ...pushed, readAt: 11 })
  assert.equal(follow.refreshed, refreshed, 'a read that matches the push asks for nothing')
  // The browser's own read failed and is later than the push, so the browser now shows it offline.
  f.watchers.answered({ ...pushed, status: 'offline', error: 'timed out', readAt: 12, spaces: [] })
  assert.equal(follow.refreshed, refreshed + 1)
  follow.listener.snapshot(listing('a'), { at: 13, sequence: 13 })
  assert.equal(f.pushed.length, 2, 'the unchanged reading corrects the browser')
  assert.equal(f.pushed.at(-1)!.status, 'online')
})

test('a released runtime watch is opened again', (t) => {
  const f = fixture(t)
  f.watchers.view()
  f.follows[0]!.ended = true
  f.watchers.sync()
  assert.equal(f.follows.length, 3)
  assert.equal(f.follows[2]!.connection.id, f.runtimes[0]!.id)
  f.watchers.sync()
  assert.equal(f.follows.length, 3, 'a live watch is kept')
})
