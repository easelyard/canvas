import test from 'node:test'
import assert from 'node:assert/strict'
import { canStartRuntime, isReachable, isStartingRuntime, runtimeStatus } from './runtime-status.ts'

test('runtimeStatus, canStartRuntime, isStartingRuntime and isReachable classify all states cleanly', () => {
  assert.equal(runtimeStatus(undefined), 'connecting')
  assert.equal(runtimeStatus({ status: 'offline' }), 'offline')
  assert.equal(runtimeStatus({ status: 'disconnected' }), 'disconnected')
  assert.equal(runtimeStatus({ status: 'starting' }), 'starting')
  assert.equal(runtimeStatus({ status: 'online' }), 'online')
  assert.equal(runtimeStatus({ status: 'online', error: 'degraded' }), 'offline')

  assert.equal(canStartRuntime(undefined), false)
  assert.equal(canStartRuntime({ status: 'offline' }), true)
  assert.equal(canStartRuntime({ status: 'starting' }), false)
  assert.equal(canStartRuntime({ status: 'disconnected' }), false)
  assert.equal(canStartRuntime({ status: 'online' }), false)

  assert.equal(isStartingRuntime(undefined), false)
  assert.equal(isStartingRuntime({ status: 'starting' }), true)
  assert.equal(isStartingRuntime({ status: 'offline' }), false)

  assert.equal(isReachable({ status: 'online' }), true)
  assert.equal(isReachable({ status: 'online', error: 'degraded' }), false)
  assert.equal(isReachable({ status: 'offline' }), false)
  assert.equal(isReachable({ status: 'starting' }), false)
})
