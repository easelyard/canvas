import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { ConnectionOffline } from './connect.ts'
import { releaseConnection } from './lifecycle.ts'
import {
  disconnectConnection,
  followRuntime,
  refreshRuntime,
  wakeConnection,
  wakeRuntime,
  type StartWatch,
} from './runtime-follow.ts'
import type { ReadMark } from './sequence.ts'
import type { RuntimeConnection } from './model.ts'
import { Store } from './state.ts'
import { createTestConnection, createTestRuntime } from './test-runtime.ts'

function fixture(t: TestContext) {
  const store = new Store(':memory:')
  const owner = createTestConnection(store)
  const connection: RuntimeConnection = createTestRuntime(store, owner)
  const watches: {
    snapshot(value: number, read: ReadMark): void
    ended(error: Error): void
    refreshed: number
    closed: boolean
  }[] = []
  const state = { refuse: false, starts: 0 }
  const start: StartWatch<number> = async (_runtime, handlers) => {
    state.starts++
    if (state.refuse) throw new Error('refused')
    const watch = { ...handlers, refreshed: 0, closed: false }
    watches.push(watch)
    return { refresh: () => watch.refreshed++, close: () => (watch.closed = true) }
  }
  const follow = (more: { closed?(): void } = {}) => {
    const seen: (number | string)[] = []
    const following = followRuntime(connection, start, {
      snapshot: (value) => seen.push(value),
      failed: (error) => seen.push(error.message),
      ...more,
    })
    return { seen, following }
  }
  t.after(() => {
    releaseConnection(owner.id)
    store.close()
  })
  return { connection, watches, state, follow }
}

test('followers of a connection share one watch, which ends with the last of them', async (t) => {
  const f = fixture(t)
  const first = f.follow()
  await sleep(1)
  const second = f.follow()
  assert.equal(f.watches.length, 1)
  assert.equal(f.watches[0]!.refreshed, 1, 'a newcomer has the connection read again')
  f.watches[0]!.snapshot(7, { at: 1, sequence: 1 })
  assert.deepEqual([first.seen, second.seen], [[7], [7]])
  first.following[Symbol.dispose]()
  assert.equal(f.watches[0]!.closed, false)
  second.following[Symbol.dispose]()
  assert.equal(f.watches[0]!.closed, true)
})

test('a broken watch is told of at once and opened again', async (t) => {
  const f = fixture(t)
  const { seen } = f.follow()
  await sleep(1)
  f.watches[0]!.ended(new Error('broken'))
  assert.deepEqual(seen, ['broken'])
  assert.deepEqual(f.follow().seen, ['broken'], 'a newcomer is told too')
  await sleep(300)
  assert.equal(f.watches.length, 2)
  f.watches[0]!.snapshot(1, { at: 1, sequence: 1 })
  f.watches[1]!.snapshot(2, { at: 2, sequence: 2 })
  assert.deepEqual(seen, ['broken', 2], 'what the old watch says no longer counts')
})

test('while a connection keeps failing, refreshes wait for its retries', async (t) => {
  const f = fixture(t)
  f.state.refuse = true
  f.follow()
  await sleep(1)
  assert.equal(f.state.starts, 1)
  for (let i = 0; i < 5; i++) refreshRuntime(f.connection)
  await sleep(100)
  assert.equal(f.state.starts, 1, 'each attempt may cost an SSH login')
  await sleep(700)
  assert.equal(f.state.starts, 3, 'retried after 250 ms, then 500 ms')
  f.state.refuse = false
  await sleep(1100)
  assert.equal(f.watches.length, 1)
})

test('wakeRuntime wakes a failing watcher out of backoff immediately', async (t) => {
  const f = fixture(t)
  f.state.refuse = true
  const { seen } = f.follow()
  await sleep(10)
  assert.equal(f.state.starts, 1)
  // Wait through first 250ms retry so the follower enters a longer 500ms backoff.
  await sleep(300)
  assert.equal(f.state.starts, 2)
  f.state.refuse = false
  wakeRuntime(f.connection)
  await sleep(40)
  assert.equal(f.state.starts, 3, 'woke immediately instead of waiting 500 ms')
  assert.equal(f.watches.length, 1)
  f.watches[0]!.snapshot(42, { at: 1, sequence: 1 })
  assert.equal(seen.at(-1), 42)
})

test('following.wake wakes a backoff-sleeping watcher and refreshes an open one', async (t) => {
  const f = fixture(t)
  f.state.refuse = true
  const { following } = f.follow()
  await sleep(10)
  assert.equal(f.state.starts, 1)
  await sleep(300)
  assert.equal(f.state.starts, 2)
  f.state.refuse = false
  following.wake()
  await sleep(40)
  assert.equal(f.state.starts, 3, 'woke immediately out of backoff')
  assert.equal(f.watches.length, 1)
  const before = f.watches[0]!.refreshed
  following.wake()
  assert.equal(f.watches[0]!.refreshed, before + 1, 'refreshes an already-open watch')
})

test("releasing a connection's connections closes its watch for good, and says so", async (t) => {
  const f = fixture(t)
  const { seen } = f.follow()
  let closed = 0
  const told = f.follow({ closed: () => void closed++ })
  // One that left before has nothing to be told.
  const left = f.follow({ closed: () => assert.fail('a follower that left is told nothing') })
  left.following[Symbol.dispose]()
  await sleep(1)
  releaseConnection(f.connection.connectionId)
  assert.equal(f.watches[0]!.closed, true)
  assert.equal(closed, 1, 'those still following hear it ended for good')
  assert.equal(told.following.closed, true)
  f.watches[0]!.ended(new Error('late'))
  await sleep(300)
  assert.deepEqual(seen, [])
  assert.equal(f.watches.length, 1)
})

test('disconnectConnection fails active watches immediately and wakeConnection wakes out of backoff', async (t) => {
  const f = fixture(t)
  const errors: Error[] = []
  followRuntime(
    f.connection,
    async (_runtime, handlers) => {
      f.state.starts++
      if (f.state.refuse) throw new ConnectionOffline()
      const watch = { ...handlers, refreshed: 0, closed: false }
      f.watches.push(watch)
      return { refresh: () => watch.refreshed++, close: () => (watch.closed = true) }
    },
    {
      snapshot: () => {},
      failed: (error) => errors.push(error),
    },
  )
  await sleep(10)
  assert.equal(f.watches.length, 1)
  f.state.refuse = true
  disconnectConnection(f.connection.connectionId)
  assert.equal(f.watches[0]!.closed, true)
  assert.ok(errors.at(-1) instanceof ConnectionOffline)
  // Enter backoff after immediate retry fails, then wake immediately on host reconnect.
  await sleep(300)
  const startsBeforeWake = f.state.starts
  f.state.refuse = false
  wakeConnection(f.connection.connectionId)
  await sleep(40)
  assert.equal(f.state.starts, startsBeforeWake + 1)
  assert.equal(f.watches.length, 2)
})
