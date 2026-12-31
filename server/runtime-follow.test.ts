import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { releaseConnection } from './lifecycle.ts'
import {
  followRuntime,
  refreshRuntime,
  restartConnection,
  restartRuntime,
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

test('a broken watch is told of at once and opened again after a fixed wait', async (t) => {
  const f = fixture(t)
  const { seen } = f.follow()
  await sleep(1)
  f.watches[0]!.ended(new Error('broken'))
  assert.deepEqual(seen, ['broken'])
  assert.deepEqual(f.follow().seen, ['broken'], 'a newcomer is told too')
  await sleep(600)
  assert.equal(f.watches.length, 2)
  f.watches[0]!.snapshot(1, { at: 1, sequence: 1 })
  f.watches[1]!.snapshot(2, { at: 2, sequence: 2 })
  assert.deepEqual(seen, ['broken', 2], 'what the old watch says no longer counts')
})

test('restart drops what is open and wakes a watch waiting to retry', async (t) => {
  const f = fixture(t)
  const { following } = f.follow()
  await sleep(1)
  restartRuntime(f.connection)
  await sleep(1)
  assert.equal(f.watches[0]!.closed, true, 'a restart closes the open watch')
  assert.equal(f.watches.length, 2, 'and opens another at once')
  f.state.refuse = true
  f.watches[1]!.ended(new Error('broken'))
  await sleep(20)
  assert.equal(f.state.starts, 2, 'waiting for its retry')
  f.state.refuse = false
  following.restart()
  await sleep(20)
  assert.equal(f.watches.length, 3, 'a restart skips the retry wait')
  const before = f.watches[2]!.refreshed
  following.refresh()
  assert.equal(f.watches[2]!.refreshed, before + 1, 'refresh rereads an open watch')
})

test('restartConnection restarts every runtime of that connection', async (t) => {
  const f = fixture(t)
  f.follow()
  await sleep(1)
  restartConnection(f.connection.connectionId)
  await sleep(1)
  assert.equal(f.watches.length, 2)
  refreshRuntime(f.connection)
  assert.equal(f.watches[1]!.refreshed, 1)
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
  await sleep(600)
  assert.deepEqual(seen, [])
  assert.equal(f.watches.length, 1)
})
