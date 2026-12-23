import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createKeepaliveCopies, keepaliveFetch } from './keepalive.ts'

test('keepalive stays within the browser budget and larger writes still go out', async () => {
  const pending: (() => void)[] = []
  const fetch = mock.fn<typeof globalThis.fetch>(
    () =>
      new Promise<Response>((resolve) => {
        pending.push(() => resolve(new Response('{}')))
      }),
  )
  const send = keepaliveFetch(fetch, 10)
  const keepalive = (call: number) => fetch.mock.calls[call]!.arguments[1]!.keepalive
  const first = send('/a', { method: 'PATCH', body: '123456', keepalive: true })
  const second = send('/b', { method: 'PATCH', body: '123456', keepalive: true })
  void send('/c', { method: 'PATCH', body: '123' })
  assert.deepEqual(
    [keepalive(0), keepalive(1), keepalive(2)],
    [true, false, false],
    'over budget falls back; unrequested stays ordinary',
  )
  pending[0]!()
  pending[1]!()
  await Promise.all([first, second])
  void send('/d', { method: 'PATCH', body: 'ü'.repeat(5), keepalive: true })
  assert.equal(keepalive(3), true, 'completed requests release their bytes')
  void send('/e', { method: 'PATCH', body: 'x', keepalive: true })
  assert.equal(keepalive(4), false, 'the budget counts encoded bytes')
})

test('a value goes out as a keepalive copy once, again after it failed or its save settled', () => {
  const copies = createKeepaliveCopies()
  assert.equal(copies.claim('note', 'a'), true)
  assert.equal(copies.claim('note', 'a'), false, 'a request already carries it')
  assert.equal(copies.claim('other', 'a'), true, 'owners are separate')
  assert.equal(copies.claim('note', 'b'), true, 'a newer value needs its own copy')
  copies.release('note', 'a')
  assert.equal(copies.claim('note', 'b'), false, 'an older failure does not release the newer copy')
  copies.release('note', 'b')
  assert.equal(copies.claim('note', 'b'), true)
  copies.forget('note')
  assert.equal(copies.claim('note', 'b'), true)
  assert.equal(copies.claim('other', 'a'), false)
  copies.forget()
  assert.equal(copies.claim('other', 'a'), true)
})
