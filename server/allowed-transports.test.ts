import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Store } from './state.ts'
import { testApp } from './test-app.ts'

function storeWithTransports(value?: string) {
  const previous = process.env.CANVAS_ALLOWED_TRANSPORTS
  try {
    if (value === undefined) delete process.env.CANVAS_ALLOWED_TRANSPORTS
    else process.env.CANVAS_ALLOWED_TRANSPORTS = value
    return new Store(':memory:')
  } finally {
    if (previous === undefined) delete process.env.CANVAS_ALLOWED_TRANSPORTS
    else process.env.CANVAS_ALLOWED_TRANSPORTS = previous
  }
}

test('transport policy defaults to all transports and rejects unknown or empty names', (t) => {
  const store = storeWithTransports()
  t.after(() => store.close())
  assert.deepEqual(store.snapshot().allowedTransports, ['local', 'ssh', 'connect'])
  for (const value of ['', 'ssh,', 'connect,unknown'])
    assert.throws(() => storeWithTransports(value), /CANVAS_ALLOWED_TRANSPORTS/)
})

test('Connect-only servers reject other transports before saving or changing an endpoint', async (t) => {
  const store = storeWithTransports(' connect ')
  t.after(() => store.close())
  store.access.addSession('browser')
  const app = testApp(store)
  const save = (transport: string, id = '') =>
    app.request('http://localhost/api/connections' + (id && '/' + id), {
      method: id ? 'PATCH' : 'POST',
      headers: { Authorization: 'Bearer browser', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Machine',
        transport,
        ...(transport === 'ssh' && { target: 'fixture' }),
      }),
    })
  const response = await save('connect')
  assert.equal(response.status, 201)
  const { id, code } = await response.json()
  for (const transport of ['local', 'ssh']) {
    assert.equal((await save(transport)).status, 403)
    assert.equal((await save(transport, id)).status, 403)
  }
  const state = store.snapshot()
  assert.deepEqual(state.allowedTransports, ['connect'])
  assert.equal(state.connections.length, 1)
  assert.equal(state.connections[0].transport, 'connect')
  assert.ok(store.access.redeemPairingCode(code))
})

test('disabled connections keep their configuration but cannot pair or reconnect', (t) => {
  const store = storeWithTransports('local,ssh')
  t.after(() => store.close())
  const { id } = store.saveConnection({ name: 'Previously paired', transport: 'connect' })
  const code = store.access.issuePairingCode(id)
  assert.equal(store.access.redeemPairingCode(code), undefined)
  const token = store.access.issueConnectionToken(id)
  assert.equal(store.access.connectionForToken(token), undefined)
  assert.equal(store.requireConnection(id).transport, 'connect')
})
