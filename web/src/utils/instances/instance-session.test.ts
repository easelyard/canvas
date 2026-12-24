import test from 'node:test'
import assert from 'node:assert/strict'
import {
  deviceKey,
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
