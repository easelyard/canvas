import { setImmediate as settle } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { EventEmitter, getEventListeners } from 'node:events'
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

test('an answered request and an opened stream leave nothing on their signal', async () => {
  const service = new ConnectService()
  const foreground = socket(),
    { signal } = new AbortController()
  service.register('cvr_1', foreground)
  const sentId = () => JSON.parse(foreground.sent.at(-1)!).id as string

  const answered = service.request('cvr_1', { operation: 'inbox-remove', paths: [] }, { signal })
  assert.equal(getEventListeners(signal, 'abort').length, 1)
  foreground.emit(
    'message',
    Buffer.from(JSON.stringify({ type: 'result', id: sentId(), ok: true, value: 'removed' })),
    false,
  )
  assert.equal(await answered, 'removed')

  const opened = service.openStream('cvr_1', { kind: 'socket', path: '/tmp/socket' }, { signal })
  assert.equal(getEventListeners(signal, 'abort').length, 1)
  assert.equal(service.acceptStream('cvr_1', sentId(), socket()), true)
  await opened

  assert.equal(getEventListeners(signal, 'abort').length, 0)
  service.close()
})
