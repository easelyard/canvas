import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createStateSubscription, type StateEventHandlers } from './state-subscription.ts'

interface OpenStream {
  signal: AbortSignal
  push(text: string): void
  end(): void
  aborted: boolean
}

function sseResponse(signal: AbortSignal) {
  const encoder = new TextEncoder()
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const handle: OpenStream = {
    signal,
    aborted: false,
    push(text) {
      controller.enqueue(encoder.encode(text))
    },
    end() {
      controller.close()
    },
  }
  const body = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value
    },
    cancel() {
      handle.aborted = true
    },
  })
  signal.addEventListener(
    'abort',
    () => {
      handle.aborted = true
      try {
        controller.error(new DOMException('Aborted', 'AbortError'))
      } catch {
        /* Already closed. */
      }
    },
    { once: true },
  )
  return { response: new Response(body, { status: 200 }), handle }
}

function harness(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let clock = 1000
  const events: string[] = []
  const failures: unknown[] = []
  const streams: OpenStream[] = []
  let unauthorized = 0
  let nextOpen: (signal: AbortSignal) => Promise<Response> = async (signal) => {
    const { response, handle } = sseResponse(signal)
    streams.push(handle)
    return response
  }
  const handlers: StateEventHandlers = {
    connected: () => void events.push('connected'),
    disconnected: () => void events.push('disconnected'),
    failed: (error) => {
      events.push('failed')
      failures.push(error)
    },
    state: () => void events.push('state'),
    topology: () => void events.push('topology'),
    devices: () => void events.push('devices'),
    account: (name) => void events.push(`account:${name}`),
    notification: () => void events.push('notification'),
  }
  const sub = createStateSubscription(handlers, {
    open: (signal) => nextOpen(signal),
    isCurrent: () => true,
    onUnauthorized: () => {
      unauthorized++
    },
    now: () => clock,
  })
  t.after(() => sub.close())
  return {
    sub,
    events,
    failures,
    streams,
    advance: (ms: number) => {
      clock += ms
    },
    tick: (ms: number) => {
      clock += ms
      t.mock.timers.tick(ms)
    },
    setOpen(fn: (signal: AbortSignal) => Promise<Response>) {
      nextOpen = fn
    },
    unauthorized: () => unauthorized,
  }
}

test('ensureLive avoids reconnect churn on fresh streams and reconnects stale ones', async (t) => {
  const h = harness(t)
  await setImmediate()
  assert.deepEqual(h.events, ['connected'])
  assert.equal(h.streams.length, 1)

  // Quick tab switch within stale threshold: stays live with zero reconnect churn.
  h.advance(5_000)
  assert.equal(h.sub.ensureLive(20_000), true)
  assert.equal(h.streams.length, 1)
  assert.deepEqual(h.events, ['connected'])

  // Keepalive refreshes lastEventAt.
  h.advance(15_000)
  h.streams[0]!.push(': keepalive\n\n')
  await setImmediate()
  h.advance(10_000)
  assert.equal(h.sub.ensureLive(20_000), true)
  assert.equal(h.streams.length, 1)

  // Silence longer than staleMs aborts the stuck stream and opens a fresh one immediately.
  h.advance(25_000)
  assert.equal(h.sub.ensureLive(20_000), false)
  await setImmediate()
  assert.equal(h.streams[0]!.aborted, true)
  assert.equal(h.streams.length, 2)
  assert.deepEqual(h.events, ['connected', 'disconnected', 'connected'])
  assert.equal(h.failures.length, 0)
})

test('failed connection invokes failed callback and ensureLive bypasses backoff sleep', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const seen: string[] = []
  const reasons: unknown[] = []
  let opens = 0
  const fresh = createStateSubscription(
    {
      connected: () => void seen.push('connected'),
      disconnected: () => void seen.push('disconnected'),
      failed: (error) => {
        seen.push('failed')
        reasons.push(error)
      },
      state: () => {},
      topology: () => {},
      devices: () => {},
      account: () => {},
      notification: () => {},
    },
    {
      open: async (signal) => {
        opens++
        if (opens === 1) throw new Error('offline')
        const { response } = sseResponse(signal)
        return response
      },
      isCurrent: () => true,
      onUnauthorized: () => {},
    },
  )
  t.after(() => fresh.close())
  await setImmediate()
  assert.deepEqual(seen, ['disconnected', 'failed'])
  assert.match(String(reasons[0]), /offline/)

  // Calling ensureLive during the 2s retry backoff reconnects immediately.
  assert.equal(fresh.ensureLive(), false)
  await setImmediate()
  assert.equal(opens, 2)
  assert.deepEqual(seen, ['disconnected', 'failed', 'connected'])
  // No duplicate retry fires when the cancelled timer window passes.
  t.mock.timers.tick(5_000)
  await setImmediate()
  assert.equal(opens, 2)
})

test('a throwing connected handler cancels the response body and retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let opens = 0
  let connected = 0
  const streams: OpenStream[] = []
  const failures: unknown[] = []
  const sub = createStateSubscription(
    {
      connected: () => {
        connected++
        if (connected === 1) throw new Error('snapshot failed')
      },
      disconnected: () => {},
      failed: (error) => void failures.push(error),
      state: () => {},
      topology: () => {},
      devices: () => {},
      account: () => {},
      notification: () => {},
    },
    {
      open: async (signal) => {
        opens++
        const { response, handle } = sseResponse(signal)
        streams.push(handle)
        return response
      },
      isCurrent: () => true,
      onUnauthorized: () => {},
    },
  )
  t.after(() => sub.close())
  await setImmediate()
  assert.equal(opens, 1)
  assert.equal(streams[0]!.aborted, true)
  assert.equal(failures.length, 1)
  t.mock.timers.tick(2_000)
  await setImmediate()
  assert.equal(opens, 2)
  assert.equal(connected, 2)
})

test('unauthorized stream stops reconnecting and notifies handler', async (t) => {
  const h = harness(t)
  await setImmediate()
  h.streams[0]!.push('event: unauthorized\ndata: {}\n\n')
  await setImmediate()
  assert.equal(h.unauthorized(), 1)
  assert.equal(h.sub.ensureLive(), false)
  h.tick(5_000)
  await setImmediate()
  assert.equal(h.streams.length, 1)
})

test('reconnect backoff grows exponentially with jitter, caps at 30s, and resets after recovery', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let opens = 0
  let shouldFail = true
  const streams: OpenStream[] = []
  const sub = createStateSubscription(
    {
      connected: () => {},
      disconnected: () => {},
      state: () => {},
      topology: () => {},
      devices: () => {},
      account: () => {},
      notification: () => {},
    },
    {
      open: async (signal) => {
        opens++
        if (shouldFail) throw new Error('offline')
        const { response, handle } = sseResponse(signal)
        streams.push(handle)
        return response
      },
      isCurrent: () => true,
      onUnauthorized: () => {},
      // random() = 1 -> full jitter ceiling: 2s, 4s, 8s, 16s, 30s, 30s
      random: () => 1,
    },
  )
  t.after(() => sub.close())

  await setImmediate()
  assert.equal(opens, 1)

  const expectedDelays = [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]
  for (const [index, delay] of expectedDelays.entries()) {
    t.mock.timers.tick(delay - 1)
    await setImmediate()
    assert.equal(opens, index + 1, `should not retry before ${delay}ms`)
    t.mock.timers.tick(1)
    await setImmediate()
    assert.equal(opens, index + 2, `should retry at ${delay}ms`)
  }

  // Recover: next connection succeeds and resets backoff.
  shouldFail = false
  t.mock.timers.tick(30_000)
  await setImmediate()
  assert.equal(opens, 8)
  assert.equal(streams.length, 1)

  // Stream closes -> first retry uses base delay (2s) again.
  shouldFail = true
  streams[0]!.end()
  await setImmediate()
  t.mock.timers.tick(1_999)
  await setImmediate()
  assert.equal(opens, 8)
  t.mock.timers.tick(1)
  await setImmediate()
  assert.equal(opens, 9)
})

test('reconnect backoff applies jitter in [0.5x, 1.0x] of the exponential ceiling', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let opens = 0
  const sub = createStateSubscription(
    {
      connected: () => {},
      disconnected: () => {},
      state: () => {},
      topology: () => {},
      devices: () => {},
      account: () => {},
      notification: () => {},
    },
    {
      open: async () => {
        opens++
        throw new Error('offline')
      },
      isCurrent: () => true,
      onUnauthorized: () => {},
      // random() = 0 -> 0.5x ceiling: 1s, 2s, 4s
      random: () => 0,
    },
  )
  t.after(() => sub.close())

  await setImmediate()
  assert.equal(opens, 1)

  for (const [index, delay] of [1_000, 2_000, 4_000].entries()) {
    t.mock.timers.tick(delay - 1)
    await setImmediate()
    assert.equal(opens, index + 1)
    t.mock.timers.tick(1)
    await setImmediate()
    assert.equal(opens, index + 2)
  }
})

test('HTTP 401 cancels response body, invokes onUnauthorized and stops retrying', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let cancelled = false
  let unauthorized = 0
  let opens = 0
  const sub = createStateSubscription(
    {
      connected: () => {},
      disconnected: () => {},
      state: () => {},
      topology: () => {},
      devices: () => {},
      account: () => {},
      notification: () => {},
    },
    {
      open: async () => {
        opens++
        return new Response(
          new ReadableStream({
            cancel() {
              cancelled = true
            },
          }),
          { status: 401 },
        )
      },
      isCurrent: () => true,
      onUnauthorized: () => {
        unauthorized++
      },
    },
  )
  t.after(() => sub.close())
  await setImmediate()
  assert.equal(cancelled, true)
  assert.equal(unauthorized, 1)
  assert.equal(sub.ensureLive(), false)
  t.mock.timers.tick(10_000)
  await setImmediate()
  assert.equal(opens, 1)
})
