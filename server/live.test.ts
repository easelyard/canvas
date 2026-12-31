import { setTimeout as sleep } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Events, Latest } from './channels.ts'
import type { FrameData } from './herdr/wire.ts'
import { LiveError, LiveService, type LiveSocket } from './live.ts'
import { Store } from './state.ts'
import type { LiveTerminal } from './live-terminal.ts'
import type { TerminalManager } from './terminals.ts'
import type { LiveState } from '../shared/live.ts'
import { registerTerminal } from './test-ids.ts'
import { createTestConnection, createTestRuntime } from './test-runtime.ts'

/** A producer socket that takes what the service sends and lets a test open or drop it. */
class TestSocket implements LiveSocket {
  readyState = 0
  bufferedAmount = 0
  readonly sent: string[] = []
  closed?: { code?: number; reason?: string }
  private readonly listeners = new Map<string, ((...args: unknown[]) => void)[]>()
  readonly url

  constructor(url: string) {
    this.url = url
  }
  on(event: string, listener: (...args: unknown[]) => void) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener])
  }
  private emit(event: string, ...args: unknown[]) {
    for (const listener of this.listeners.get(event) ?? []) listener(...args)
  }
  send(data: string) {
    this.sent.push(data)
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason }
    this.readyState = 3
    this.emit('close')
  }
  open() {
    this.readyState = 1
    this.emit('open')
  }
  /** The server dropping the connection, which a producer takes up again. */
  drop() {
    this.readyState = 3
    this.emit('close')
  }
}

const grid = (text: string, width: number, height: number): FrameData => ({
  width,
  height,
  cells: Array.from({ length: width * height }, (_, index) => ({
    symbol: text[index] ?? ' ',
    fg: 0,
    bg: 0,
    modifier: 0,
    skip: false,
    hyperlink: null,
  })),
  hyperlinks: [],
  cursor: null,
  graphics: Buffer.alloc(0),
})

/** A window that shows whatever grid a test gives it. */
function fakeWindow(connectionId: string, terminalId: string, cols = 20, rows = 3) {
  const screen = new Latest<{ grid: FrameData; mouse: never[] }>()
  let holder: ((removed: boolean) => void) | undefined
  const terminal = {
    connectionId,
    terminalId,
    cols,
    rows,
    closed: false,
    proc: { screen },
    hold: (closed: (removed: boolean) => void) => {
      holder = closed
      return { [Symbol.dispose]: () => (holder = undefined) }
    },
  }
  return {
    terminal: terminal as unknown as LiveTerminal,
    show: (text: string, width = cols, height = rows) =>
      screen.set({ grid: grid(text, width, height), mouse: [] }),
    /** The connection is lost, not the window, which opens again as another terminal. */
    lose: () => {
      terminal.closed = true
      holder?.(false)
    },
  }
}

/** The wait a frame takes, which a test cannot hurry. */
const settle = () => sleep(80)

async function fixture(t: TestContext, reopenMs = [1]) {
  const store = new Store(':memory:')
  const connection = createTestConnection(store)
  const runtime = createTestRuntime(store, connection)
  const terminalId = registerTerminal(store, runtime.id, 'window')
  let window = fakeWindow(connection.id, terminalId)
  const published: (LiveState | object)[] = []
  const sockets: TestSocket[] = []
  const requests: { url: URL; method: string; body?: unknown }[] = []
  const opened = new Events<LiveTerminal>()
  const terminals = {
    opened,
    windowState: () => {},
    publish: async (_terminalId: string, message: object) => void published.push(message),
    open: async () => {
      if (window.terminal.closed) window = fakeWindow(connection.id, terminalId)
      return window.terminal
    },
  } as Pick<TerminalManager, 'open' | 'opened' | 'windowState' | 'publish'>
  const answers: { answer?: Record<string, unknown> } = {}
  // What each producer socket does once the service has made it.
  let connected = (socket: TestSocket) => socket.open()
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    requests.push({
      url,
      method: init.method ?? 'GET',
      ...(init.body ? { body: JSON.parse(String(init.body)) as unknown } : {}),
    })
    if (url.pathname.endsWith('/api/v1/user/streams')) return Response.json([])
    const run = sockets.length + 1
    return Response.json(
      answers.answer ?? {
        id: 9,
        url: 'https://asciinema.example/s/9',
        ws_producer_url: `wss://asciinema.org/ws/S/producer-${run}`,
        run_token: `run-${run}`,
      },
    )
  }) as typeof fetch
  let recorded = false
  const service = new LiveService({
    store,
    terminals,
    recorded: () => recorded,
    fetch: fetchImpl,
    connect: (url) => {
      const socket = new TestSocket(url)
      sockets.push(socket)
      queueMicrotask(() => connected(socket))
      return socket
    },
    reopenMs,
  })
  // The credential Canvas makes for its built-in server, claimed there by its owner.
  service.authorize('asciinema.org')
  t.after(async () => {
    await service.close()
    store.close()
  })
  return {
    service,
    terminalId,
    get window() {
      return window
    },
    sockets,
    requests,
    published,
    set recorded(value: boolean) {
      recorded = value
    },
    set answer(value: Record<string, unknown> | undefined) {
      answers.answer = value
    },
    set connected(value: (socket: TestSocket) => void) {
      connected = value
    },
  }
}

const refusal = (reason: LiveError['reason']) => (error: unknown) =>
  error instanceof LiveError && error.reason === reason
const events = (socket: TestSocket) =>
  socket.sent.slice(1).map((line) => JSON.parse(line) as [number, string, string])

test('a stream opens with a v3 header, then the screen the window shows', async (t) => {
  const f = await fixture(t)
  const descriptor = await f.service.start(f.terminalId, 'asciinema.org')
  assert.equal(descriptor.url, 'https://asciinema.example/s/9')
  const [socket] = f.sockets
  const header = JSON.parse(socket!.sent[0]!) as {
    version: number
    term: { cols: number; rows: number; type: string; theme: { palette: string } }
  }
  assert.equal(header.version, 3)
  assert.equal(header.term.type, 'xterm-256color')
  assert.equal(header.term.cols, 20)
  assert.equal(header.term.rows, 3)
  // The player draws in the window's own colours, as a recording's header says.
  assert.equal(header.term.theme.palette.split(':').length, 16)

  f.window.show('hello')
  await settle()
  const output = events(socket!).find(([, code]) => code === 'o')
  assert.ok(output, 'the screen is sent as output')
  assert.match(output[2], /hello/u)
  // The create went out live, and nothing else about the stream was named: the server decides.
  assert.deepEqual(f.requests[0]!.body, { live: true })
})

test('a resize is sent before the frame that shows the new size', async (t) => {
  const f = await fixture(t)
  await f.service.start(f.terminalId, 'asciinema.org')
  const [socket] = f.sockets
  f.window.show('x', 30, 4)
  await settle()
  const resize = events(socket!).find(([, code]) => code === 'r')
  assert.ok(resize, 'the size change is sent')
  assert.equal(resize[2], '30x4')
  const output = events(socket!)
    .filter(([, code]) => code === 'o')
    .at(-1)
  // A terminal that was a different size has to be drawn from nothing.
  assert.ok(output![2].startsWith('\x1b[0m\x1b[H\x1b[2J'))
})

test('a window is streamed once at a time, and every viewer hears of it', async (t) => {
  const f = await fixture(t)
  await f.service.start(f.terminalId, 'asciinema.org')
  await assert.rejects(f.service.start(f.terminalId, 'asciinema.org'), refusal('live-active'))
  const live = f.published.at(-1) as LiveState
  assert.equal(live.type, 'live')
  assert.equal(live.live?.url, 'https://asciinema.example/s/9')
  assert.equal(live.live?.serverId, 'asciinema.org')
})

test('a window whose recording began while its stream was starting is not streamed', async (t) => {
  const f = await fixture(t)
  const starting = f.service.start(f.terminalId, 'asciinema.org')
  f.recorded = true
  await assert.rejects(starting, refusal('recording-active'))
  assert.equal(f.service.current(f.terminalId), null)
  assert.equal(f.sockets.length, 0)
})

test('stopping ends the run the server was told about, not just the socket', async (t) => {
  const f = await fixture(t)
  await f.service.start(f.terminalId, 'asciinema.org')
  const [socket] = f.sockets
  assert.deepEqual(await f.service.stop(f.terminalId), { ok: true })
  assert.deepEqual(socket!.closed, { code: 1000, reason: 'ended' })
  const live = f.published.at(-1) as LiveState
  assert.equal(live.live, null)
  assert.deepEqual(await f.service.stop(f.terminalId), {
    ok: false,
    reason: 'refused',
  })
})

test('a dropped socket resumes its run with the same token, and shows the screen again', async (t) => {
  const f = await fixture(t)
  await f.service.start(f.terminalId, 'asciinema.org')
  const [socket] = f.sockets
  f.window.show('still here')
  await settle()
  socket!.drop()
  await settle()
  assert.equal(f.sockets.length, 2)
  // The server is asked to resume the run in progress, not to start another.
  const resume = f.requests.at(-1)!
  assert.equal(resume.method, 'PATCH')
  assert.deepEqual(resume.body, { live: true, run_token: 'run-1' })
  assert.equal(f.sockets[1]!.url, 'wss://asciinema.org/ws/S/producer-2')
  const reopened = f.sockets[1]!
  const header = JSON.parse(reopened.sent[0]!) as { version: number }
  assert.equal(header.version, 3)
  // What was on screen during the gap is shown at once, so a viewer sees no blank window.
  const output = events(reopened).find(([, code]) => code === 'o')
  assert.match(output![2], /still here/u)
})

test('a stream stopped before its socket opens is refused, and the socket closed', async (t) => {
  const f = await fixture(t)
  f.connected = () => {}
  const started = assert.rejects(
    f.service.start(f.terminalId, 'asciinema.org'),
    refusal('live-unavailable'),
  )
  await settle()
  assert.deepEqual(await f.service.stop(f.terminalId), { ok: true })
  await started
  assert(f.sockets[0]!.closed)
  assert.equal(f.service.current(f.terminalId), null)
})

test('a stream stopped while it resumes closes the socket it resumed on', async (t) => {
  const f = await fixture(t)
  await f.service.start(f.terminalId, 'asciinema.org')
  f.connected = () => {}
  f.sockets[0]!.drop()
  await settle()
  assert.equal(f.sockets.length, 2)
  await f.service.stop(f.terminalId)
  assert(f.sockets[1]!.closed)
})

test('losing a socket twice schedules only one reattach', async (t) => {
  const f = await fixture(t, [1, 120])
  await f.service.start(f.terminalId, 'asciinema.org')
  f.sockets[0]!.drop()
  f.sockets[0]!.drop()
  await sleep(160)
  assert.equal(f.sockets.length, 2)
  assert(f.service.current(f.terminalId))
})

test('a socket that never opens is tried again after growing waits', async (t) => {
  const f = await fixture(t, [1, 60_000])
  await f.service.start(f.terminalId, 'asciinema.org')
  f.connected = (socket) => socket.drop()
  f.sockets[0]!.drop()
  await settle()
  assert.equal(f.sockets.length, 2)
})

for (const [first, second] of [
  ['socket', 'window'],
  ['window', 'socket'],
])
  test(`a stream survives losing its ${first} and then its ${second}`, async (t) => {
    const f = await fixture(t, [20])
    await f.service.start(f.terminalId, 'asciinema.org')
    if (first === 'socket') f.sockets[0]!.drop()
    f.window.lose()
    if (first === 'window') f.sockets[0]!.drop()
    await settle()
    assert(f.service.current(f.terminalId))
    assert.equal(f.sockets.length, 2)
    f.window.show('back')
    await settle()
    assert(events(f.sockets[1]!).some(([, code, data]) => code === 'o' && data.includes('back')))
  })

test('a server names no address but one Canvas can use', async (t) => {
  // A page of another scheme is not a link, and a socket must stay on the server's own host and
  // matching scheme (https -> wss, http -> ws).
  for (const answer of [
    { url: 'javascript:alert(1)', ws_producer_url: 'wss://asciinema.org/ws/S/t' },
    { url: 'https://asciinema.example/s/9', ws_producer_url: 'file:///etc/passwd' },
    { url: 'https://asciinema.example/s/9', ws_producer_url: 'http://asciinema.org/ws/S/t' },
    { url: 'https://asciinema.example/s/9', ws_producer_url: 'ws://asciinema.org/ws/S/t' },
    { url: 'https://asciinema.example/s/9', ws_producer_url: 'wss://evil.example/ws/S/t' },
    { url: 'https://asciinema.example/s/9', ws_producer_url: 'wss://asciinema.org:8443/ws/S/t' },
  ]) {
    const f = await fixture(t)
    f.answer = answer
    await assert.rejects(f.service.start(f.terminalId, 'asciinema.org'), refusal('live-refused'))
    assert.equal(f.sockets.length, 0)
  }
  // An http server requires ws: on the same host:port, rejecting wss: or other hosts.
  for (const ws_producer_url of [
    'wss://box.local:4000/ws/S/t',
    'ws://other.local:4000/ws/S/t',
    'ws://box.local:4001/ws/S/t',
  ]) {
    const f = await fixture(t)
    const added = f.service.addServer('http://box.local:4000')
    f.service.authorize(added.id)
    f.answer = { url: 'http://box.local:4000/s/9', ws_producer_url }
    await assert.rejects(f.service.start(f.terminalId, added.id), refusal('live-refused'))
    assert.equal(f.sockets.length, 0)
  }
  const f = await fixture(t)
  const added = f.service.addServer('http://box.local:4000')
  f.service.authorize(added.id)
  f.answer = { url: 'http://box.local:4000/s/9', ws_producer_url: 'ws://box.local:4000/ws/S/t' }
  await f.service.start(f.terminalId, added.id)
  assert.equal(f.sockets[0]!.url, 'ws://box.local:4000/ws/S/t')
})

test('a server without a claimed credential streams nothing', async (t) => {
  const f = await fixture(t)
  const added = f.service.addServer('https://box.local:4000')
  assert.equal(added.authorized, false)
  await assert.rejects(f.service.start(f.terminalId, added.id), refusal('live-unauthorized'))
})

test('a credential stays in Canvas: the browser sees a link and a yes or no', async (t) => {
  const f = await fixture(t)
  const { url } = f.service.authorize('asciinema.org')
  const [, installId] = /^https:\/\/asciinema\.org\/connect\/([0-9a-f-]{36})$/u.exec(url)!
  const servers = f.service.servers()
  assert.deepEqual([servers[0]!.id, servers[0]!.authorized], ['asciinema.org', true])
  assert(!JSON.stringify(servers).includes(installId!))
})

test('a server streaming a window keeps its credential until the stream ends', async (t) => {
  const f = await fixture(t)
  const first = f.service.authorize('asciinema.org').url
  await f.service.start(f.terminalId, 'asciinema.org')
  assert.equal(f.service.servers()[0]!.streaming, true)
  const busy = refusal('live-server-busy')
  assert.throws(() => f.service.reset('asciinema.org'), busy)
  assert.throws(() => f.service.removeServer('asciinema.org'), busy)
  await f.service.stop(f.terminalId)
  assert.equal(f.service.servers()[0]!.streaming, false)
  // A reset forgets the credential and makes another: its owner claims the new link.
  const { url } = f.service.reset('asciinema.org')
  assert.notEqual(url, first)
  assert.match(url, /^https:\/\/asciinema\.org\/connect\/[0-9a-f-]{36}$/u)
  assert.equal(f.service.servers()[0]!.authorized, true)
})
