import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CanvasError } from '../cli/errors.ts'
import { parseAllowedTransports } from './auth.ts'
import { ConnectService } from './connect.ts'
import { Machines } from './machine.ts'
import { Store } from './state.ts'
import { testApp } from './test-app.ts'

const storeWithTransports = (value?: string) => new Store(':memory:', parseAllowedTransports(value))

test('transport policy defaults to all transports and rejects unknown or empty names', (t) => {
  const store = storeWithTransports()
  t.after(() => store.close())
  assert.deepEqual(store.snapshot().allowedTransports, ['local', 'ssh', 'connect'])
  for (const value of ['', 'ssh,', 'connect,unknown']) {
    assert.throws(
      () => parseAllowedTransports(value),
      (error: unknown) =>
        error instanceof CanvasError &&
        error.message === 'Invalid CANVAS_ALLOWED_TRANSPORTS. Use local, ssh or connect.',
    )
  }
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

test('a disabled connection keeps its settings and can be renamed with its runtimes edited', async (t) => {
  const store = storeWithTransports('connect')
  t.after(() => store.close())
  store.access.addSession('browser')
  const app = testApp(store, {
    terminals: {
      closeConnection: async (_id: string, afterClose?: () => Promise<void>) => {
        await afterClose?.()
      },
    },
  })
  const { id } = store.saveConnection({
    name: 'Old SSH',
    transport: 'ssh',
    target: 'fixture',
  })
  const runtime = store.saveRuntime({ connectionId: id, name: 'Old core', runtime: 'hc' })
  const request = (method: string, path: string, body: unknown) =>
    app.request(`http://localhost${path}`, {
      method,
      headers: { Authorization: 'Bearer browser', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const renamed = await request('PATCH', `/api/connections/${id}`, { name: 'New SSH' })
  assert.equal(renamed.status, 200)
  assert.equal(store.requireConnection(id).name, 'New SSH')
  const edited = await request('PATCH', `/api/runtimes/${runtime.id}`, {
    name: 'New core',
    runtime: 'hc',
  })
  assert.equal(edited.status, 200)
  assert.equal(store.requireRuntime(runtime.id).runtime.name, 'New core')
  const switched = await request('PATCH', `/api/connections/${id}`, { transport: 'connect' })
  assert.equal(switched.status, 200, 'switching to an allowed transport is permitted')
  const back = await request('PATCH', `/api/connections/${id}`, { transport: 'local' })
  assert.equal(back.status, 403, 'switching to a disabled transport is refused')
})

test('a disabled local connection is never launched', async (t) => {
  const store = storeWithTransports('connect')
  t.after(() => store.close())
  store.saveConnection({ name: 'Local', transport: 'local' })
  const connect = new ConnectService()
  t.after(() => connect.close())
  const online = t.mock.method(connect, 'online', () => true)
  const machines = new Machines({
    store,
    connect,
    host: '127.0.0.1',
    port: 3010,
    log() {},
  })
  t.after(() => machines.close())
  machines.sync()
  assert.equal(online.mock.callCount(), 0, 'nothing tries to reach the disabled connection')
})

test('reset pairing is refused when Connect is disabled or the connection is not Connect', async (t) => {
  const connectOnly = storeWithTransports('connect')
  t.after(() => connectOnly.close())
  connectOnly.access.addSession('browser')
  const local = connectOnly.saveConnection({ name: 'Local', transport: 'local' })
  const app = testApp(connectOnly, {
    terminals: {
      closeConnection: async (_id: string, afterClose?: () => Promise<void>) => {
        await afterClose?.()
      },
    },
  })
  const reset = (application: typeof app, id: string) =>
    application.request(`http://localhost/api/connections/${id}/reset-pairing`, {
      method: 'POST',
      headers: { Authorization: 'Bearer browser', 'Content-Type': 'application/json' },
    })
  assert.equal((await reset(app, local.id)).status, 400)

  const noConnect = storeWithTransports('local,ssh')
  t.after(() => noConnect.close())
  noConnect.access.addSession('browser')
  const paired = noConnect.saveConnection({ name: 'Paired', transport: 'connect' })
  const other = testApp(noConnect, {
    terminals: {
      closeConnection: async (_id: string, afterClose?: () => Promise<void>) => {
        await afterClose?.()
      },
    },
  })
  assert.equal((await reset(other, paired.id)).status, 400)
})
