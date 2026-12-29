import test from 'node:test'
import assert from 'node:assert/strict'
import { canStartRuntime, isReachable } from './runtime-status.ts'

test('canStartRuntime is true only for offline runtimes, never disconnected or online ones', () => {
  assert.equal(canStartRuntime(undefined), false)
  assert.equal(canStartRuntime({ status: 'offline' }), true)
  assert.equal(canStartRuntime({ status: 'disconnected' }), false)
  assert.equal(canStartRuntime({ status: 'online' }), false)
  assert.equal(isReachable({ status: 'online' }), true)
  assert.equal(isReachable({ status: 'online', error: 'degraded' }), false)
  assert.equal(isReachable({ status: 'offline' }), false)
})
