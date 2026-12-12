import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type WebSocket from 'ws'
import { ConnectService } from './connect.ts'

class FakeSocket extends EventEmitter {
  sent: string[] = []
  send(data: string, callback?: (error?: Error) => void) {
    this.sent.push(data)
    callback?.()
  }
  close() {}
  terminate() {}
}

const socket = () => new FakeSocket() as unknown as WebSocket & FakeSocket
const settle = () => new Promise((resolve) => setImmediate(resolve))

test('an upgrading client keeps its stream when the foreground is replaced', async () => {
  const service = new ConnectService()
  const foreground = socket(),
    upgrading = socket(),
    controller = new AbortController()
  service.register('cvr_1', foreground)
  const offered = service
    .offer(
      upgrading,
      'cvr_1',
      { kind: 'socket', path: '/tmp/socket' },
      { signal: controller.signal },
    )
    .then(
      () => 'resolved',
      (error: Error) => `rejected: ${error.message}`,
    )
  service.disconnect('cvr_1')
  await settle()
  assert.notEqual(
    await Promise.race([offered, Promise.resolve('open')]),
    'rejected: Connection offline',
  )
  controller.abort(new Error('withdrawn'))
  assert.equal(await offered, 'rejected: withdrawn')
  service.close()
})

test('a foreground offer fails with its foreground', async () => {
  const service = new ConnectService()
  const foreground = socket()
  service.register('cvr_1', foreground)
  const offered = service.offer(foreground, 'cvr_1', { kind: 'socket', path: '/tmp/socket' }).then(
    () => 'resolved',
    (error: Error) => `rejected: ${error.message}`,
  )
  service.disconnect('cvr_1')
  assert.equal(await offered, 'rejected: Connection offline')
  service.close()
})
