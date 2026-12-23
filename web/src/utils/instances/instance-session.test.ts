import test from 'node:test'
import assert from 'node:assert/strict'
import { removeSessionToken, sessionToken, storeSessionToken } from './instance-session.ts'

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
