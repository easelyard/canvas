import test from 'node:test'
import assert from 'node:assert/strict'
import {
  deviceKey,
  forgetInstanceLogin,
  removeSessionToken,
  sessionToken,
  storeSessionToken,
} from './instance-session.ts'

test('persistent sessions remain scoped to instance ID and exact API base', () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    },
    removeItem: (key: string) => {
      values.delete(key)
    },
  }
  const one = { id: 'one', base: 'https://one.example/canvas/' },
    two = { id: 'two', base: 'https://two.example/canvas/' }
  storeSessionToken(one, 'synthetic-one', storage)
  storeSessionToken(two, 'synthetic-two', storage)
  assert.equal(sessionToken(one, storage), 'synthetic-one')
  assert.equal(sessionToken(two, storage), 'synthetic-two')
  assert.equal(sessionToken({ ...one, base: 'https://changed.example/canvas/' }, storage), '')
  assert.equal(sessionToken({ ...one, id: 'missing' }, storage), '')
  removeSessionToken(one.id, storage)
  assert.equal(sessionToken(one, storage), '')
  assert.equal(sessionToken(two, storage), 'synthetic-two')
  storeSessionToken(two, '', storage)
  assert.equal(values.size, 0)
})

test('device keys survive sign-out without crossing instances or changed endpoints', () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  }
  const instance = { id: 'one', base: 'https://one.example/canvas/' }
  assert.equal(
    deviceKey(instance, () => 'first', storage),
    'first',
  )
  removeSessionToken(instance.id, storage)
  assert.equal(
    deviceKey(instance, () => 'second', storage),
    'first',
  )
  assert.equal(
    deviceKey({ ...instance, id: 'other' }, () => 'other', storage),
    'other',
  )
  assert.equal(
    deviceKey({ ...instance, base: 'https://new.example/' }, () => 'new', storage),
    'new',
  )
})

test('forgetting an instance ends its session on the server', async (context) => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  }
  const requests: { url: string; init?: RequestInit }[] = []
  const request = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init })
    return new Response('{}')
  }) as typeof fetch
  context.after(() => {
    globalThis.fetch = request
  })
  const instance = { id: 'one', base: 'https://one.example/canvas/' }
  storeSessionToken(instance, 'synthetic-one', storage)
  deviceKey(instance, () => 'device-key', storage)
  forgetInstanceLogin(instance, storage)
  assert.deepEqual(requests, [
    {
      url: 'https://one.example/canvas/api/logout',
      init: {
        method: 'POST',
        headers: { Authorization: 'Bearer synthetic-one', 'Content-Type': 'application/json' },
        credentials: 'omit',
        keepalive: true,
      },
    },
  ])
  assert.equal(sessionToken(instance, storage), '')
  assert.equal(
    deviceKey(instance, () => 'new-key', storage),
    'new-key',
  )
  forgetInstanceLogin(instance, storage)
  assert.equal(requests.length, 1)
})
