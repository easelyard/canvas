import { setImmediate as settle } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { EventEmitter, getEventListeners } from 'node:events'
import { test } from 'node:test'
import type WebSocket from 'ws'
import { ConnectService } from './connect.ts'

class FakeSocket extends EventEmitter {
  sent: string[] = []
  closed: string[] = []
  send(data: string, callback?: (error?: Error) => void) {
    this.sent.push(data)
    callback?.()
  }
  close(code?: number, reason?: string) {
    this.closed.push(`${String(code ?? '')} ${reason ?? ''}`.trim())
    this.emit('close')
  }
  terminate() {
    this.close()
  }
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

  const answered = service.request(
    'cvr_1',
    { operation: 'preview-stop', id: 'fixture' },
    { signal },
  )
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

test('a stream is independent of the foreground socket that asked for it', async () => {
  const service = new ConnectService()
  const foreground = socket(),
    upgrading = socket(),
    dialled = socket(),
    dialledOffer = socket()
  service.register('cvr_1', foreground)
  const sentId = (owner: FakeSocket) => JSON.parse(owner.sent.at(-1)!).id as string
  const opened = service.openStream('cvr_1', { kind: 'socket', path: '/tmp/socket' })
  assert.equal(service.acceptStream('cvr_1', sentId(foreground), dialled), true)
  await opened
  const offered = service.offer(upgrading, 'cvr_1', { kind: 'socket', path: '/tmp/socket' })
  assert.equal(service.acceptStream('cvr_1', sentId(upgrading), dialledOffer), true)
  await offered
  service.disconnect('cvr_1')
  assert.deepEqual(dialled.closed, [], 'a stream ends with its own socket, not the foreground')
  assert.deepEqual(dialledOffer.closed, [])
  service.close()
})

test('replacing a foreground fails its pending requests at once', async () => {
  const service = new ConnectService()
  const foreground = socket(),
    replacement = socket()
  service.register('cvr_1', foreground)
  const pending = service.request('cvr_1', { operation: 'preview-stop', id: 'fixture' })
  service.register('cvr_1', replacement)
  await assert.rejects(pending, /Connection offline/)
  assert.deepEqual(foreground.closed, ['4001 Connection replaced'])
  service.close()
})

test('disconnecting a foreground fails its pending streams and requests at once', async () => {
  const service = new ConnectService()
  const foreground = socket()
  service.register('cvr_1', foreground)
  const request = service.request('cvr_1', { operation: 'preview-stop', id: 'fixture' })
  const stream = service.openStream('cvr_1', { kind: 'socket', path: '/tmp/socket' })
  service.disconnect('cvr_1')
  await assert.rejects(request, /Connection offline/)
  await assert.rejects(stream, /Connection offline/)
  service.close()
})

test('a request on a foreground socket fails when that socket closes', async () => {
  const service = new ConnectService()
  const foreground = socket()
  service.register('cvr_1', foreground)
  const pending = service.request('cvr_1', { operation: 'preview-stop', id: 'fixture' })
  foreground.close()
  await assert.rejects(pending, /Connection offline/)
  service.close()
})

test('acceptStream rejects a duplicate dial-back for the same id in the same tick', async () => {
  const service = new ConnectService()
  const foreground = socket(),
    first = socket(),
    second = socket()
  service.register('cvr_1', foreground)
  const opened = service.openStream('cvr_1', { kind: 'socket', path: '/tmp/socket' })
  const id = JSON.parse(foreground.sent.at(-1)!).id as string
  assert.equal(service.acceptStream('cvr_1', id, first), true)
  assert.equal(service.acceptStream('cvr_1', id, second), false)
  const stream = await opened
  stream.destroy()
  service.close()
})

test('streams on one foreground add no close listeners of their own', async () => {
  const service = new ConnectService()
  const foreground = socket()
  service.register('cvr_1', foreground)
  const baseline = getEventListeners(foreground, 'close').length
  for (let i = 0; i < 5; i++) {
    const opened = service.openStream('cvr_1', { kind: 'socket', path: '/tmp/socket' })
    const id = JSON.parse(foreground.sent.at(-1)!).id as string
    const dialled = socket()
    assert.equal(service.acceptStream('cvr_1', id, dialled), true)
    assert.equal(getEventListeners(foreground, 'close').length, baseline)
    const stream = await opened
    stream.destroy()
    dialled.close()
    assert.equal(getEventListeners(foreground, 'close').length, baseline)
  }
  service.close()
})

test('statusChanges reports foreground register and disconnect transitions', () => {
  const service = new ConnectService()
  const changes: Array<{ connectionId: string; online: boolean }> = []
  const sub = service.statusChanges.subscribe((event) => changes.push(event))
  const first = socket()
  service.register('cvr_1', first)
  service.disconnect('cvr_1')
  const second = socket()
  service.register('cvr_1', second)
  second.close()
  assert.deepEqual(changes, [
    { connectionId: 'cvr_1', online: true },
    { connectionId: 'cvr_1', online: false },
    { connectionId: 'cvr_1', online: true },
    { connectionId: 'cvr_1', online: false },
  ])
  sub[Symbol.dispose]()
  service.close()
})
