import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { isId } from '../shared/ids.ts'
import { hashPassword } from './auth.ts'
import { Store } from './state.ts'
import { testApp } from './test-app.ts'

test('a device survives sign-out and a new login replaces only its own session', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  store.updateSettings({ devices: { historyHours: 0 } })
  const username = 'test'
  const password = 'fixture-password'
  const app = testApp(store, {
    accounts: { account: { username, passwordHash: hashPassword(password) } },
  })
  const request = (path: string, token?: string, body?: unknown) =>
    app.request(`http://localhost/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: 'Bearer ' + token }),
      },
      body: JSON.stringify(body),
    })
  async function login(deviceKey: string) {
    const reply = await request('login', undefined, { username, password, deviceKey })
    assert.equal(reply.status, 200)
    const { token, deviceId } = await reply.json()
    assert(isId('device', deviceId))
    assert.equal((await (await request('session', token)).json()).deviceId, deviceId)
    return { token, deviceId }
  }
  const key = randomUUID()
  const desk = await login(key)
  const phone = await login(randomUUID())
  assert.notEqual(phone.deviceId, desk.deviceId)
  assert.equal(store.presence.list().length, 2)
  const replacement = await login(key)
  assert.equal(replacement.deviceId, desk.deviceId)
  assert(!store.access.hasSession(desk.token))
  assert(store.access.hasSession(phone.token))

  const loggedOut = await request(`devices/${desk.deviceId}/logout`, phone.token, {})
  assert.equal(loggedOut.status, 200)
  assert(!store.access.hasSession(replacement.token))
  assert(store.access.hasSession(phone.token))
  assert.deepEqual(
    store.presence.list().map((device) => device.id),
    [phone.deviceId],
  )
  assert.equal((await login(key)).deviceId, desk.deviceId)
})
