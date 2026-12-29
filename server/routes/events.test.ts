import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../state.ts'
import { testApp } from '../test-app.ts'

test('events stream coalesces account updates through flush and tolerates closed readers', async (t) => {
  const store = new Store(':memory:')
  let username = 'alice'
  const app = testApp(store, {
    accounts: {
      get account() {
        return { username }
      },
    } as never,
  })
  store.access.addSession('session-1')
  t.after(() => store.close())

  const response = await app.request('http://localhost/api/events', {
    headers: {
      Host: 'localhost',
      Authorization: 'Bearer session-1',
    },
  })
  assert.equal(response.status, 200)
  const reader = response.body!.getReader()
  t.after(() => reader.cancel())

  // Before the initial frame is read, desiredSize is 0. Emit two account updates while
  // backpressured; only the latest username should be flushed.
  username = 'bob'
  store.emit('account')
  username = 'carol'
  store.emit('account')

  const initial = new TextDecoder().decode((await reader.read()).value)
  assert.match(initial, /event: state/u)

  const next = new TextDecoder().decode((await reader.read()).value)
  assert.match(next, /event: account\ndata: \{"username":"carol"\}/u)

  // Cancel the reader and emit further events; server must not throw on enqueue.
  await reader.cancel()
  username = 'dave'
  store.emit('account')
  store.publish()
})
