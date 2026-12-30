import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { IncomingMessage } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { WebSocket } from 'ws'
import { BrowserSockets } from './browser-sockets.ts'
import { Store } from './state.ts'
import type { TerminalChannel } from './terminal-channels.ts'
import { testConnectionId, testRuntimeId } from './test-ids.ts'

class FakeSocket extends EventEmitter {
  readyState = 1
  sent: Record<string, unknown>[] = []
  closed?: [number, string]
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  close(code: number, reason: string) {
    this.closed = [code, reason]
  }
  terminate() {
    this.readyState = 3
    this.emit('close', 1006)
  }
  say(message: object) {
    this.emit('message', Buffer.from(JSON.stringify(message)), false)
  }
}

async function fixture(
  t: TestContext,
  options: {
    runtimeStatus?: (
      runtimeId: string,
    ) => 'online' | 'offline' | 'disconnected' | 'starting' | undefined
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-browser-sockets-'))
  const store = new Store(join(root, 'canvas.db'))
  t.after(async () => {
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  const connection = { id: testConnectionId(), name: 'Alpha', transport: 'local' } as const
  store.saveConnection(connection)
  const runtime = store.saveRuntime({
    id: testRuntimeId(),
    connectionId: connection.id,
    name: 'herdr',
    runtime: 'herdr',
  })
  store.directory.register(runtime.id, 'space', 'window', 'Window')
  const terminalId = store.directory.idOf(runtime.id, 'window')!
  store.access.addSession('session')
  /** The channel in control of each window: the last one connected. */
  const controllers = new Map<string, TerminalChannel>()
  const ended: string[] = []
  const browsers = new BrowserSockets({
    store,
    assets: undefined!,
    terminals: {
      connect: async (id: string, channel: TerminalChannel) => void controllers.set(id, channel),
      recipient: async (id: string) => {
        const channel = controllers.get(id)
        return channel && { channel, isCurrent: () => channel.readyState === 1 }
      },
    } as never,
    uploads: { disconnected: () => ended.push('uploads') } as never,
    references: {
      received: (kind: string, id: string, _channel: unknown, session: string) =>
        ended.push(`${kind} ${id} ${session}`),
    } as never,
    runtimeStatus: options.runtimeStatus,
  })
  /** A browser that has signed in at an address, and may have opened a window. */
  const browser = (url = '/api/terminal', opens?: string) => {
    const ws = new FakeSocket()
    const request = { url, headers: {}, socket: new EventEmitter() } as unknown as IncomingMessage
    browsers.serve(ws as unknown as WebSocket, request)
    ws.say({ type: 'auth', token: 'session' })
    if (opens)
      ws.say({ type: 'open', channel: 1, view: 'view-0001', attempt: 1, terminalId: opens })
    return ws
  }
  return { store, browsers, runtime, terminalId, browser, ended }
}

test('a socket naming more than one API base, or a foreign one, is refused', async (t) => {
  const { browser } = await fixture(t)
  for (const query of [
    'apiBase=https://canvas.example&apiBase=https://other.example',
    'apiBase=file:///etc',
  ]) {
    const ws = browser(`/api/terminal?${query}`)
    assert.deepEqual(ws.closed, [1008, 'Invalid Canvas API base'])
    assert.deepEqual(ws.sent, [])
  }
  assert.equal(browser('/api/terminal?apiBase=https://canvas.example').closed, undefined)
})

test('a window of a runtime that is gone is said to be, and its channel ends', async (t) => {
  const { store, runtime, terminalId, browser } = await fixture(t)
  store.removeRuntime(runtime.id)
  const [hello, status, close] = browser(undefined, terminalId).sent
  assert.equal(hello!.type, 'hello')
  assert.equal(status!.error, 'Connection not found')
  assert.equal(close!.type, 'close')
})

test('a window opens files in the browser in control of it, until that browser signs out', async (t) => {
  const { store, browsers, terminalId, browser, ended } = await fixture(t)
  assert.equal(await browsers.recipient(terminalId), undefined)
  const ws = browser('/api/terminal?apiBase=https://canvas.example', terminalId)
  const recipient = (await browsers.recipient(terminalId))!
  assert.equal(recipient.session, 'session')
  assert.equal(recipient.captureBase, 'https://canvas.example/')
  assert.equal(recipient.isCurrent(), true)
  ws.say({ channel: 1, seq: 1, type: 'url-received', id: 'reference' })
  assert.deepEqual(ended, ['url reference session'])

  store.access.removeSession('session')
  assert.deepEqual(ws.closed, [1008, 'Session expired'])
  assert.equal(recipient.isCurrent(), false)
  assert.equal(ended.at(-1), 'uploads')
})

test('open short-circuits immediately when the active watcher reports a non-online runtime', async (t) => {
  let status: 'online' | 'offline' | 'disconnected' | 'starting' | undefined = 'offline'
  const { terminalId, browser } = await fixture(t, { runtimeStatus: () => status })
  for (const [value, expectedError] of [
    ['offline', 'Runtime offline'],
    ['disconnected', 'Connection offline'],
    ['starting', 'Runtime is starting'],
  ] as const) {
    status = value
    const [, reply, close] = browser(undefined, terminalId).sent
    assert.equal(reply!.status, 'error')
    assert.equal(reply!.error, expectedError)
    assert.equal(close!.type, 'close')
  }
  status = undefined
  const [, connecting] = browser(undefined, terminalId).sent
  assert.equal(connecting!.status, 'connecting', 'unwatched runtimes still connect normally')
})
