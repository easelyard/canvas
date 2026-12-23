import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import type { RuntimeListing, RuntimeSnapshot } from './runtimes.ts'
import type { FollowListener } from './runtime-follow.ts'
import { ConnectionOffline } from './connect.ts'
import { ConnectionWatchers } from './connection-watchers.ts'
import type { RuntimeConnection } from './model.ts'
import { Store } from './state.ts'
import { createTestConnection } from './test-runtime.ts'

function fixture(t: TestContext) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const connection = createTestConnection(store, { name: 'One' })
  const runtimes = [
    store.saveRuntime({ connectionId: connection.id, name: 'Herdr', runtime: 'herdr' }),
    store.saveRuntime({ connectionId: connection.id, name: 'Core', runtime: 'hc' }),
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
    progress: () => new Map(),
    graceMs: 30,
  })
  const pushed: RuntimeSnapshot[] = []
  watchers.changes.subscribe((resource) => pushed.push(resource))
  t.after(() => watchers[Symbol.dispose]())
  return { store, connection, runtimes, follows, watchers, pushed }
}
const listing = (name: string): RuntimeListing => ({
  spaces: [{ id: 'space', name, terminals: [] }],
})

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
  listener.snapshot(listing('a'), { at: f.pushed.at(-1)!.readAt + 1, sequence: 5 })
  assert.equal(f.pushed.at(-1)!.status, 'online')
})

test('connection edits refresh its runtimes; runtime edits replace only that runtime', (t) => {
  const f = fixture(t)
  f.watchers.view()
  f.store.saveConnection({ ...f.connection, name: 'Two' })
  f.watchers.sync()
  assert.equal(f.follows.length, 2)
  assert.deepEqual(
    f.follows.map((follow) => follow.refreshed),
    [1, 1],
  )

  f.store.saveRuntime({ ...f.runtimes[0]!, name: 'Renamed' })
  f.watchers.sync()
  assert.equal(f.follows.length, 2, 'a rename keeps both watches')
  assert.equal(f.follows[0]!.refreshed, 2)

  f.store.saveRuntime({ ...f.runtimes[0]!, runtime: 'hc' })
  f.watchers.sync()
  assert.equal(f.follows[0]!.ended, true)
  assert.equal(f.follows[1]!.ended, false)
  assert.equal(f.follows.length, 3)
  f.follows[0]!.listener.snapshot(listing('late'), { at: 6, sequence: 6 })
  assert.equal(f.pushed.length, 0, 'a replaced runtime says nothing more')

  f.store.removeRuntime(f.runtimes[1]!.id)
  f.watchers.sync()
  assert.equal(f.follows[1]!.ended, true)
})

test('the terminal directory survives disconnects and follows only the newest listing', (t) => {
  const f = fixture(t)
  f.watchers.view()
  const { listener, connection } = f.follows[0]!
  const publish = (at: number, present = true) =>
    listener.snapshot(
      {
        spaces: [
          {
            id: 's',
            name: 'Work',
            terminals: present ? [{ id: 'tab', name: 'Build', panes: [], status: 'working' }] : [],
          },
        ],
      },
      { at, sequence: at },
    )
  publish(1)
  const id = f.store.directory.idOf(connection.id, 'tab')!
  f.store.contents.updateComposer({ terminalId: id }, 'draft')
  f.store.canvases.save({
    id: 'work',
    name: 'Work',
    nodes: [{ type: 'terminal', id, x: 1, y: 1, width: 480, height: 302 }],
  })
  listener.failed(new Error('offline'))
  assert.equal(f.pushed.at(-1)?.spaces[0]?.terminals[0]?.id, id)
  const now = f.pushed.at(-1)!.readAt
  publish(now + 2)
  assert.equal(f.store.directory.register(connection.id, 'previous', 'tab', 'Late'), id)
  assert.equal(f.store.directory.spaces(connection.id).length, 1)
  assert.equal(f.store.directory.idOf(connection.id, 'tab'), id)
  assert.equal(f.store.contents.currentComposer({ terminalId: id }).content, 'draft')
  publish(now + 4, false)
  publish(now + 3)
  const { status, spaces } = f.pushed.at(-1)!
  assert.deepEqual([status, spaces], ['online', [{ id: 's', name: 'Work', terminals: [] }]])
  assert.equal(f.store.directory.idOf(connection.id, 'tab'), undefined)
  assert.equal(f.store.contents.composer({ terminalId: id }), undefined)
  assert.deepEqual(f.store.canvases.get('work')!.nodes, [])
  publish(now + 5)
  const reopened = f.store.directory.idOf(connection.id, 'tab')
  assert(reopened && reopened !== id)
  f.store.saveRuntime({ ...f.runtimes[0]!, herdrSession: 'replacement' })
  f.watchers.sync()
  publish(now + 6)
  assert.equal(f.store.directory.idOf(connection.id, 'tab'), undefined)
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
