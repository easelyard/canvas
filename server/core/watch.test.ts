import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import type { CoreNotification, CoreRpc } from './rpc.ts'
import { watchCore } from './watch.ts'

function fixture(t: test.TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const order: string[] = [],
    endings: string[] = [],
    values: number[] = []
  let listen!: (event: CoreNotification) => unknown,
    streamClosed!: () => void,
    count = 0,
    gate: Promise<void> | undefined
  const disposable = { [Symbol.dispose]() {} }
  const rpc = {
    async subscribe(_params: object, listener: typeof listen) {
      order.push('subscribe')
      listen = listener
      return {
        stream: {
          onClose(listener: () => void) {
            streamClosed = listener
            return disposable
          },
        },
        start: () => order.push('start'),
        close() {},
      }
    },
    onClose: () => disposable,
    close: () => order.push('close'),
  } as unknown as Pick<CoreRpc, 'subscribe' | 'onClose' | 'close'>
  const watch = watchCore(
    rpc,
    async () => {
      order.push('read')
      await gate
      return ++count
    },
    { snapshot: (value) => values.push(value), ended: (error) => endings.push(error.message) },
  )
  const emit = (method: CoreNotification['method'], type = 'title') =>
    void listen({ method, params: { seq: 1, type } } as unknown as CoreNotification)
  /** Moves the clock and lets the timer and read that fall due run. */
  const advance = async (ms: number) => {
    now += ms
    t.mock.timers.tick(ms)
    await tick()
  }
  return {
    order,
    endings,
    values,
    watch,
    emit,
    end: () => streamClosed(),
    hold(value?: Promise<void>) {
      gate = value
    },
    advance,
  }
}

test('the watch reads after the subscription started, and collapses a burst', async (t) => {
  const f = fixture(t)
  await tick()
  assert.deepEqual(f.order, ['subscribe', 'start', 'read'])
  await f.advance(1000)
  for (let i = 0; i < 10; i++) f.emit('event')
  await f.advance(99)
  assert.deepEqual(f.values, [1])
  await f.advance(1)
  assert.deepEqual(f.values, [1, 2])
  f.watch.close()
})

test('heartbeats and sizes cause no read; missed events cause one at once', async (t) => {
  const f = fixture(t)
  await tick()
  f.emit('heartbeat')
  f.emit('event', 'size')
  await f.advance(1000)
  assert.deepEqual(f.values, [1])
  f.emit('missed')
  await tick()
  assert.deepEqual(f.values, [1, 2])
  f.watch.close()
})

test('a change during a read is read afterwards, never beside it', async (t) => {
  const f = fixture(t)
  await tick()
  const { promise, resolve: release } = Promise.withResolvers<void>()
  f.hold(promise)
  f.emit('missed')
  f.emit('missed')
  await tick()
  assert.equal(f.order.filter((entry) => entry === 'read').length, 2)
  f.hold()
  release()
  await tick()
  await f.advance(1000)
  assert.deepEqual(f.values, [1, 2, 3])
  f.watch.close()
})

test('the end of the stream ends the watch', async (t) => {
  const f = fixture(t)
  await tick()
  f.end()
  assert.deepEqual(f.endings, ['Core ended the event stream'])
  assert.equal(f.order.at(-1), 'close')
})

test('closing the watch is not its ending', async (t) => {
  const f = fixture(t)
  await tick()
  f.watch.close()
  assert.deepEqual(f.endings, [])
})
