import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

const workerSource = await readFile(
  new URL('../../../notification-worker.js', import.meta.url),
  'utf8',
)
async function click(
  url: string,
  terminals: Array<{
    url: string
    focus(): Promise<void>
    navigate?(url: string): Promise<unknown>
    postMessage(value: unknown): void
  }>,
) {
  let listener: (event: unknown) => void = () => {},
    task: Promise<void> | undefined,
    closed = false
  const opened: string[] = []
  runInNewContext(workerSource, {
    URL,
    URLSearchParams,
    self: {
      location: { origin: 'https://canvas.example' },
      addEventListener: (_name: string, receive: typeof listener) => {
        listener = receive
      },
      clients: {
        matchAll: async () => terminals,
        openWindow: async (value: string) => {
          opened.push(value)
        },
      },
    },
  })
  listener({
    notification: {
      data: {
        type: 'canvas-notification',
        url,
        instance: 'backend',
        connectionId: 'machine',
        runtimeId: 'runtime',
        terminalId: 'window',
      },
      close() {
        closed = true
      },
    },
    waitUntil(value: Promise<void>) {
      task = value
    },
  })
  await task
  return { opened, closed }
}
test('notification click focuses the matching saved instance without switching another client', async () => {
  const focused: string[] = [],
    messages: Array<{ type: string; runtimeId: string; terminalId: string }> = []
  const client = (instance: string) => ({
    url: `https://canvas.example/#/i/${instance}/overview`,
    focus: async () => {
      focused.push(instance)
    },
    postMessage: (value: (typeof messages)[number]) => {
      messages.push(value)
    },
  })
  const result = await click('https://canvas.example/#/i/b/overview?view=paged', [
    client('a'),
    client('b'),
  ])
  assert.deepEqual(focused, ['b'])
  assert.equal(messages.length, 1)
  assert.equal(messages[0].type, 'canvas:notification-open')
  assert.equal(messages[0].runtimeId, 'runtime', 'the click keeps the Runtime it names')
  assert.equal(messages[0].terminalId, 'window')
  assert(result.closed)
  assert.deepEqual(result.opened, [])
})
test('a closed matching view opens its safe frontend URL; external destinations are rejected', async () => {
  const url = 'https://canvas.example/#/i/b/overview'
  assert.deepEqual((await click(url, [])).opened, [url])
  assert.deepEqual(await click('https://elsewhere.example/', []), { opened: [], closed: false })
})
test('a click with Canvas open on another instance moves that window instead of opening one', async () => {
  const focused: string[] = [],
    navigated: string[] = []
  const window = {
    url: 'https://canvas.example/#/i/a/overview',
    focus: async () => {
      focused.push('a')
    },
    navigate: async (value: string) => {
      navigated.push(value)
      return window
    },
    postMessage: () => assert.fail('the window is moved, not told'),
  }
  const url = 'https://canvas.example/#/i/b/overview'
  const result = await click(url, [window])
  assert.deepEqual(focused, ['a'])
  assert.deepEqual(navigated, [url])
  assert.deepEqual(result.opened, [])
})
test('a window that this worker does not control is left, and the address opens in a new one', async () => {
  const window = {
    url: 'https://canvas.example/#/i/a/overview',
    focus: () => assert.fail('the click may focus or open one window, and this one stays'),
    navigate: () => Promise.reject(new TypeError('This worker does not control the client')),
    postMessage: () => assert.fail('the window is on another instance'),
  }
  const url = 'https://canvas.example/#/i/b/overview'
  assert.deepEqual((await click(url, [window])).opened, [url])
})
