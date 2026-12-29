import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { writable } from './stream.ts'

test('writable resolves immediately for destroyed, closed, or ended streams', async () => {
  const destroyed = new PassThrough()
  destroyed.destroy()
  await writable(destroyed)
  assert.equal(getEventListeners(destroyed, 'drain').length, 0)
  assert.equal(getEventListeners(destroyed, 'close').length, 0)

  const ended = new PassThrough()
  ended.end()
  await writable(ended)
  assert.equal(getEventListeners(ended, 'drain').length, 0)
})

test('writable resolves on drain, close, or error and cleans up all listeners', async () => {
  for (const event of ['drain', 'close', 'error'] as const) {
    const stream = new PassThrough()
    const waiting = writable(stream)
    assert.equal(getEventListeners(stream, 'drain').length, 1)
    assert.equal(getEventListeners(stream, 'close').length, 1)
    assert.equal(getEventListeners(stream, 'error').length, 1)
    if (event === 'error') stream.emit('error', new Error('boom'))
    else stream.emit(event)
    await waiting
    assert.equal(getEventListeners(stream, 'drain').length, 0)
    assert.equal(getEventListeners(stream, 'close').length, 0)
    assert.equal(getEventListeners(stream, 'error').length, 0)
  }
})
