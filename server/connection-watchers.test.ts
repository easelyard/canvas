import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import type { RuntimeListing, RuntimeSnapshot } from './runtime.ts'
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
  const presence = new Map<string, boolean>([[connection.id, true]])
  const follows: {
    connection: RuntimeConnection
    listener: FollowListener<RuntimeListing>
    refreshed: number
    restarted: number
    ended: boolean
  }[] = []
  const watchers = new ConnectionWatchers({
    store,
    follow(connection, listener) {
      const follow = { connection, listener, refreshed: 0, restarted: 0, ended: false }
      follows.push(follow)
      return {
        refresh: () => follow.refreshed++,
        restart: () => follow.restarted++,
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
    online: (connectionId) => presence.get(connectionId) ?? false,
    graceMs: 30,
    settleMs: 40,
  })
  const pushed: RuntimeSnapshot[] = []
  watchers.changes.subscribe((resource) => pushed.push(resource))
  t.after(() => watchers[Symbol.dispose]())
  return { store, connection, runtimes, presence, follows, watchers, pushed }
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

test('only a listing that differs is pushed; a new browser reads cached snapshots without extra refreshes', (t) => {
  const f = fixture(t)
  f.watchers.view()
  const [herdr, core] = f.follows
  herdr!.listener.snapshot(listing('a'), { at: 1, sequence: 1 })
  herdr!.listener.snapshot(listing('a'), { at: 2, sequence: 2 })
  assert.equal(f.pushed.length, 1)
  const firstRevision = f.pushed[0]!.revision
  core!.listener.failed(new Error('offline'))
  assert.deepEqual(
    f.watchers.current().map((item) => [item.id, item.status]),
    [
      [f.runtimes[0]!.id, 'online'],
      [f.runtimes[1]!.id, 'offline'],
    ],
  )
  assert.ok(f.watchers.current()[1]!.revision > firstRevision)
  f.watchers.view()
  assert.equal(herdr!.refreshed, 0)
  assert.equal(core!.refreshed, 0)
  assert.equal(f.pushed.length, 2, 'opening a second viewer does not re-broadcast')
  f.watchers.refreshAll()
  assert.equal(herdr!.refreshed, 1)
  assert.equal(core!.refreshed, 1)
})

test('status is derived from presence, starting and the last read', (t) => {
  const f = fixture(t)
  f.watchers.view()
  const { listener } = f.follows[0]!
  listener.snapshot(listing('a'), { at: 4, sequence: 4 })
  listener.failed(new Error('unreachable'))
  listener.failed(new Error('unreachable'))
  assert.deepEqual(
    f.pushed.map((resource) => resource.status),
    ['online', 'offline'],
  )
  // A dropped foreground means disconnected, whatever the watch last saw.
  f.presence.set(f.connection.id, false)
  f.watchers.connectionChanged(f.connection.id, false)
  assert.equal(f.pushed.at(-1)!.status, 'disconnected')
  const disconnected = f.pushed.at(-1)!.revision
  // A foreground registering restarts the watch; the state stays disconnected until it reads.
  f.presence.set(f.connection.id, true)
  f.watchers.connectionChanged(f.connection.id, true)
  assert.equal(f.follows[0]!.restarted, 1)
  listener.snapshot(listing('a'), { at: 5, sequence: 5 })
  assert.equal(f.pushed.at(-1)!.status, 'online')
  assert.ok(
    f.pushed.every((item, i) => i === 0 || item.revision > f.pushed[i - 1]!.revision),
    'each publication has a higher revision',
  )
  assert.ok(disconnected > 0)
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

  f.follows[0]!.listener.snapshot(listing('before'), { at: 1, sequence: 1 })
  f.follows[1]!.listener.snapshot(listing('keep'), { at: 2, sequence: 2 })
  assert.equal(f.watchers.current().length, 2)
  const pushedBeforeReplace = f.pushed.length

  f.store.saveRuntime({ ...f.runtimes[0]!, runtime: 'hc' })
  f.watchers.sync()
  assert.equal(f.follows[0]!.ended, true)
  assert.equal(f.follows[1]!.ended, false)
  assert.equal(f.follows.length, 3)
  assert.deepEqual(
    f.watchers.current().map((item) => item.id),
    [f.runtimes[1]!.id],
    'a replaced runtime clears its cached snapshot',
  )
  f.follows[0]!.listener.snapshot(listing('late'), { at: 6, sequence: 6 })
  assert.equal(f.pushed.length, pushedBeforeReplace, 'a replaced runtime says nothing more')

  f.store.removeRuntime(f.runtimes[1]!.id)
  f.watchers.sync()
  assert.equal(f.follows[1]!.ended, true)
  assert.deepEqual(f.watchers.current(), [], 'a removed runtime clears its cached snapshot')
})

test('the terminal directory survives failures and follows each new listing', (t) => {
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
  publish(3)
  assert.equal(f.store.directory.register(connection.id, 'previous', 'tab', 'Late'), id)
  assert.equal(f.store.directory.spaces(connection.id).length, 1)
  assert.equal(f.store.directory.idOf(connection.id, 'tab'), id)
  assert.equal(f.store.contents.currentComposer({ terminalId: id }).content, 'draft')
  publish(4, false)
  const { status, spaces } = f.pushed.at(-1)!
  assert.deepEqual([status, spaces], ['online', [{ id: 's', name: 'Work', terminals: [] }]])
  assert.equal(f.store.directory.idOf(connection.id, 'tab'), undefined)
  assert.equal(f.store.contents.composer({ terminalId: id }), undefined)
  assert.deepEqual(f.store.canvases.get('work')!.nodes, [])
  publish(5)
  const reopened = f.store.directory.idOf(connection.id, 'tab')
  assert(reopened && reopened !== id)
  f.store.saveRuntime({ ...f.runtimes[0]!, herdrSession: 'replacement' })
  f.watchers.sync()
  assert.equal(f.store.directory.idOf(connection.id, 'tab'), undefined)
})

test('replacing a foreground keeps the last state until the new watch reads', (t) => {
  const f = fixture(t)
  f.watchers.view()
  const { listener } = f.follows[0]!
  listener.snapshot(listing('a'), { at: 1, sequence: 1 })
  const pushed = f.pushed.filter((item) => item.id === f.runtimes[0]!.id).length
  f.watchers.connectionChanged(f.connection.id, true)
  assert.equal(f.follows[0]!.restarted, 1)
  assert.equal(
    f.pushed.filter((item) => item.id === f.runtimes[0]!.id).length,
    pushed,
    'a replacement does not go offline first',
  )
  assert.equal(f.watchers.latest(f.runtimes[0]!.id)!.status, 'online')
})

test('presence changes reach a watcher that never read, and replayed snapshots are cached', (t) => {
  const f = fixture(t)
  f.presence.set(f.connection.id, false)
  f.watchers.view()
  assert.deepEqual(
    f.watchers.current().map((item) => item.status),
    ['disconnected', 'disconnected'],
  )
  f.presence.set(f.connection.id, true)
  f.watchers.connectionChanged(f.connection.id, true)
  assert.equal(f.follows[0]!.restarted, 1)
  f.follows[0]!.listener.snapshot(listing('a'), { at: 1, sequence: 1 })
  assert.equal(f.watchers.latest(f.runtimes[0]!.id)!.status, 'online')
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

test('start coalesces, publishes starting, settles on the watch and aborts when the link drops', async (t) => {
  const f = fixture(t)
  const resolved = f.store.resolveRuntime(f.runtimes[0]!.id)!.runtime
  f.watchers.view()
  const follow = f.follows[0]!
  follow.listener.snapshot(listing('Windows'), { at: 1, sequence: 1 })
  follow.listener.failed(new Error('not running'))
  assert.equal(f.watchers.latest(resolved.id)!.status, 'offline')

  const gate = Promise.withResolvers<void>()
  let runCalls = 0
  const run = async (_target: RuntimeConnection, signal: AbortSignal) => {
    runCalls++
    await gate.promise
    signal.throwIfAborted()
  }

  const first = f.watchers.start(resolved, run)
  const second = f.watchers.start(resolved, run)
  assert.equal(runCalls, 1, 'concurrent starts coalesce into one run')
  const starting = f.watchers.latest(resolved.id)!
  assert.equal(starting.status, 'starting')
  assert.equal(starting.spaces[0]?.name, 'Windows', 'starting keeps the last listing')

  gate.resolve()
  await sleep(5)
  assert.equal(follow.restarted, 1, 'a successful start restarts the watch')
  follow.listener.snapshot(listing('Windows'), { at: 2, sequence: 2 })
  const [a, b] = await Promise.all([first, second])
  assert.equal(a?.status, 'online')
  assert.equal(b?.status, 'online')
  assert.equal(f.watchers.latest(resolved.id)!.status, 'online')

  // Dropping the host connection aborts an in-flight start with ConnectionOffline.
  const failing = f.watchers.start(resolved, async (_target, signal) => {
    await new Promise<void>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  })
  assert.equal(f.watchers.latest(resolved.id)!.status, 'starting')
  f.presence.set(f.connection.id, false)
  f.watchers.connectionChanged(f.connection.id, false)
  await assert.rejects(failing, ConnectionOffline)
  assert.equal(f.watchers.latest(resolved.id)!.status, 'disconnected')
})

test('a presence return restarts the watch without publishing a state before it reads', (t) => {
  const f = fixture(t)
  f.watchers.view()
  const id = f.runtimes[0]!.id
  f.follows[0]!.listener.snapshot(listing('a'), { at: 1, sequence: 1 })
  f.presence.set(f.connection.id, false)
  f.watchers.connectionChanged(f.connection.id, false)
  assert.equal(f.watchers.latest(id)!.status, 'disconnected')
  const pushed = f.pushed.length
  f.presence.set(f.connection.id, true)
  f.watchers.connectionChanged(f.connection.id, true)
  assert.equal(f.follows[0]!.restarted, 1)
  assert.equal(f.pushed.length, pushed, 'no state is invented before the new reading')
  assert.equal(f.watchers.latest(id)!.status, 'disconnected')
  f.follows[0]!.listener.snapshot(listing('b'), { at: 2, sequence: 2 })
  assert.equal(f.watchers.latest(id)!.status, 'online')
  assert.equal(f.pushed.at(-1)!.status, 'online')
})

test('a first online connection publishes nothing until the watch reports', (t) => {
  const f = fixture(t)
  f.presence.set(f.connection.id, false)
  f.watchers.view()
  assert.deepEqual(
    f.watchers.current().map((item) => item.status),
    ['disconnected', 'disconnected'],
  )
  const pushed = f.pushed.length
  f.presence.set(f.connection.id, true)
  f.watchers.connectionChanged(f.connection.id, true)
  assert.equal(f.pushed.length, pushed, 'uncertainty is not shown as offline')
  assert.ok(f.pushed.every((item) => item.status !== 'offline' || item.error))
  f.follows[0]!.listener.snapshot(listing('a'), { at: 1, sequence: 1 })
  assert.equal(f.watchers.latest(f.runtimes[0]!.id)!.status, 'online')
})

test('every emitted offline snapshot carries a reason', async (t) => {
  const f = fixture(t)
  const resolved = f.store.resolveRuntime(f.runtimes[0]!.id)!.runtime
  f.watchers.view()
  f.follows[0]!.listener.failed(new Error('unreachable'))
  f.follows[1]!.listener.failed(new Error('unreachable'))
  f.store.saveRuntime({ ...f.runtimes[0]!, name: 'Renamed' })
  f.watchers.sync()
  await assert.rejects(
    f.watchers.start(resolved, async () => {}),
    /did not report/,
  )
  assert.ok(f.pushed.length > 0)
  assert.ok(
    f.pushed.every((item) => item.status !== 'offline' || (item.error && item.error.length > 0)),
  )
})

test('a rename while a runtime has no reading waits for the watch', (t) => {
  const f = fixture(t)
  f.watchers.view()
  assert.equal(f.watchers.latest(f.runtimes[0]!.id), undefined)
  const pushed = f.pushed.length
  f.store.saveRuntime({ ...f.runtimes[0]!, name: 'Renamed' })
  f.watchers.sync()
  assert.equal(f.pushed.length, pushed)
  f.follows[0]!.listener.snapshot(listing('a'), { at: 1, sequence: 1 })
  assert.equal(f.watchers.latest(f.runtimes[0]!.id)!.name, 'Renamed')
})

test('a start that settles without a reading reports a failure', async (t) => {
  const f = fixture(t)
  const resolved = f.store.resolveRuntime(f.runtimes[0]!.id)!.runtime
  f.watchers.view()
  await assert.rejects(
    f.watchers.start(resolved, async () => {}),
    /did not report/,
  )
  assert.equal(f.watchers.latest(resolved.id)!.status, 'offline')
  assert.match(f.watchers.latest(resolved.id)!.error ?? '', /did not report/)
})

test('a presence return while an aborted start is still in flight publishes nothing', async (t) => {
  const f = fixture(t)
  const resolved = f.store.resolveRuntime(f.runtimes[0]!.id)!.runtime
  f.watchers.view()
  const follow = f.follows[0]!
  follow.listener.snapshot(listing('old'), { at: 1, sequence: 1 })
  const gate = Promise.withResolvers<void>()
  const starting = f.watchers.start(resolved, async () => {
    await gate.promise
  })
  f.presence.set(f.connection.id, false)
  f.watchers.connectionChanged(f.connection.id, false)
  const published = f.pushed.length
  f.presence.set(f.connection.id, true)
  f.watchers.connectionChanged(f.connection.id, true)
  gate.resolve()
  await assert.rejects(starting, /Connection offline/)
  assert.equal(f.pushed.length, published, 'no stale online state before the new watch reads')
  assert.equal(f.watchers.latest(resolved.id)!.status, 'disconnected')
  follow.listener.snapshot(listing('fresh'), { at: 2, sequence: 2 })
  assert.equal(f.watchers.latest(resolved.id)!.status, 'online')
})

test('a start failure with an empty message still carries a reason', async (t) => {
  const f = fixture(t)
  const resolved = f.store.resolveRuntime(f.runtimes[0]!.id)!.runtime
  f.watchers.view()
  await assert.rejects(
    f.watchers.start(resolved, async () => {
      throw new Error('')
    }),
  )
  const failed = f.watchers.latest(resolved.id)!
  assert.equal(failed.status, 'offline')
  assert.equal(failed.error, 'Failed to start runtime')
})

test('an aborted old start does not clear a newer start', async (t) => {
  const f = fixture(t)
  const resolved = f.store.resolveRuntime(f.runtimes[0]!.id)!.runtime
  f.watchers.view()
  const firstGate = Promise.withResolvers<void>()
  const first = f.watchers.start(resolved, async (_target, signal) => {
    await firstGate.promise
    signal.throwIfAborted()
  })
  // The connection drops and returns while the first start is in flight.
  f.presence.set(f.connection.id, false)
  f.watchers.connectionChanged(f.connection.id, false)
  f.presence.set(f.connection.id, true)
  f.watchers.connectionChanged(f.connection.id, true)
  const secondGate = Promise.withResolvers<void>()
  const second = f.watchers.start(resolved, async () => {
    await secondGate.promise
  })
  firstGate.resolve()
  await assert.rejects(first, /Connection offline/)
  assert.equal(f.watchers.latest(resolved.id)!.status, 'starting')
  secondGate.resolve()
  await sleep(1)
  f.follows[0]!.listener.snapshot(listing('fresh'), { at: 2, sequence: 2 })
  assert.equal((await second)?.status, 'online')
})

test('a failed start is published as the runtime error', async (t) => {
  const f = fixture(t)
  const resolved = f.store.resolveRuntime(f.runtimes[0]!.id)!.runtime
  f.watchers.view()
  f.follows[0]!.listener.snapshot(listing('a'), { at: 1, sequence: 1 })
  await assert.rejects(
    f.watchers.start(resolved, async () => {
      throw new Error('herdr is not installed')
    }),
    /herdr is not installed/,
  )
  const failed = f.watchers.latest(resolved.id)!
  assert.equal(failed.status, 'offline')
  assert.equal(failed.error, 'herdr is not installed')
})

test('a connection drop while a start settles rejects it', async (t) => {
  const f = fixture(t)
  const resolved = f.store.resolveRuntime(f.runtimes[0]!.id)!.runtime
  f.watchers.view()
  f.follows[0]!.listener.snapshot(listing('a'), { at: 1, sequence: 1 })
  const starting = f.watchers.start(resolved, async () => {})
  await sleep(5)
  f.presence.set(f.connection.id, false)
  f.watchers.connectionChanged(f.connection.id, false)
  await assert.rejects(starting, ConnectionOffline)
  assert.equal(f.watchers.latest(resolved.id)!.status, 'disconnected')
})

test('a start and a read both settle on the next outcome', async (t) => {
  const f = fixture(t)
  const resolved = f.store.resolveRuntime(f.runtimes[0]!.id)!.runtime
  f.watchers.view()
  const follow = f.follows[0]!
  follow.listener.snapshot(listing('old'), { at: 1, sequence: 1 })
  const started = f.watchers.start(resolved, async () => {})
  const reading = f.watchers.read(resolved)
  await sleep(5)
  follow.listener.snapshot(listing('new'), { at: 2, sequence: 2 })
  const [first, second] = await Promise.race([
    Promise.all([started, reading]),
    sleep(500).then(() => assert.fail('a waiter missed the reading')),
  ])
  assert.equal(first?.spaces[0]?.name, 'new')
  assert.ok(second)
  assert.equal(f.watchers.latest(resolved.id)!.status, 'online')
})

test('a read whose runtime is removed is released without a snapshot', async (t) => {
  const f = fixture(t)
  const resolved = f.store.resolveRuntime(f.runtimes[0]!.id)!.runtime
  f.watchers.view()
  f.follows[0]!.listener.snapshot(listing('old'), { at: 1, sequence: 1 })
  const pending = f.watchers.read(resolved)
  f.store.removeRuntime(resolved.id)
  f.watchers.sync()
  const result = await Promise.race([
    pending,
    sleep(500).then(() => assert.fail('the read was not released')),
  ])
  assert.equal(result, undefined)
})

test('read restarts the watch and answers with the fresh result', async (t) => {
  const f = fixture(t)
  const resolved = f.store.resolveRuntime(f.runtimes[0]!.id)!.runtime
  f.watchers.view()
  const follow = f.follows[0]!
  follow.listener.snapshot(listing('old'), { at: 1, sequence: 1 })
  const before = f.watchers.latest(resolved.id)!.revision
  const pending = f.watchers.read(resolved)
  assert.equal(follow.restarted, 1)
  follow.listener.snapshot(listing('new'), { at: 2, sequence: 2 })
  const result = await pending
  assert.equal(result!.spaces[0]!.name, 'new')
  assert.ok(result!.revision > before)
})
