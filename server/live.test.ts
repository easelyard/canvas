import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Events, Latest } from './channels.ts'
import type { FrameData } from './herdr/wire.ts'
import { LiveError, LiveService, type LiveSocket } from './live.ts'
import { Store, type Connection, type Runtime } from './state.ts'
import type { LiveTerminal, TerminalManager, WindowState } from './terminals.ts'
import type { LiveState } from '../shared/live.ts'
import { connectionRuntime } from './state.ts'
import { testConnectionId, testRuntimeId } from './test-ids.ts'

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
function fakeWindow(connectionId: string, runtimeId: string, cols = 20, rows = 3) {
  const screen = new Latest<{ grid: FrameData; mouse: never[] }>()
  const terminal = {
    connectionId,
    runtimeId,
    windowId: 'window',
    cols,
    rows,
    closed: false,
    proc: { screen },
    hold: () => ({ [Symbol.dispose]() {} }),
  }
  return {
    terminal: terminal as unknown as LiveTerminal,
    show: (text: string, width = cols, height = rows) =>
      screen.set({ grid: grid(text, width, height), mouse: [] }),
  }
}

/** The wait a frame takes, which a test cannot hurry. */
const settle = () => sleep(80)

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'canvas-live-'))
  const store = new Store(join(root, 'canvas.db'))
  const connection = store.put<Connection>('connection', {
    id: testConnectionId(),
    name: 'Server',
    transport: 'local',
  })
  const runtime: Runtime = {
    id: testRuntimeId(),
    connectionId: connection.id,
    name: 'herdr',
    runtime: 'herdr',
  }
  store.put('runtime', runtime)
  const runtimeConnection = connectionRuntime(connection, runtime)
  const target = { runtimeId: runtime.id, spaceId: 'space', windowId: 'window' }
  const window = fakeWindow(connection.id, runtime.id)
  const published: (LiveState | object)[] = []
  const states: WindowState[] = []
  const sockets: TestSocket[] = []
  const requests: { url: URL; method: string; body?: unknown }[] = []
  const opened = new Events<LiveTerminal>()
  const terminals = {
    opened,
    windowState: (state: WindowState) => void states.push(state),
    publish: async (_runtimeId: string, _windowId: string, message: object) =>
      void published.push(message),
    open: async () => window.terminal,
  } as Pick<TerminalManager, 'open' | 'opened' | 'windowState' | 'publish'>
  const answers: { answer?: Record<string, unknown> } = {}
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
        ws_producer_url: `wss://asciinema.example/ws/S/producer-${run}`,
        run_token: `run-${run}`,
      },
    )
  }) as typeof fetch
  const service = new LiveService({
    store,
    terminals,
    fetch: fetchImpl,
    connect: (url) => {
      const socket = new TestSocket(url)
      sockets.push(socket)
      queueMicrotask(() => socket.open())
      return socket
    },
    reopenMs: [1],
  })
  // The credential Canvas makes for its built-in server, claimed there by its owner.
  service.authorize('asciinema.org')
  return {
    service,
    store,
    connection,
    runtime: runtimeConnection,
    target,
    window,
    sockets,
    requests,
    published,
    states,
    opened,
    set answer(value: Record<string, unknown> | undefined) {
      answers.answer = value
    },
  }
}

const events = (socket: TestSocket) =>
  socket.sent.slice(1).map((line) => JSON.parse(line) as [number, string, string])

test('a stream opens with a v3 header, then the screen the window shows', async () => {
  const f = await fixture()
  const descriptor = await f.service.start(f.runtime, f.target, 'asciinema.org')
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

test('a resize is sent before the frame that shows the new size', async () => {
  const f = await fixture()
  await f.service.start(f.runtime, f.target, 'asciinema.org')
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

test('a window is streamed once at a time, and every viewer hears of it', async () => {
  const f = await fixture()
  await f.service.start(f.runtime, f.target, 'asciinema.org')
  await assert.rejects(f.service.start(f.runtime, f.target, 'asciinema.org'), (error: unknown) => {
    assert.ok(error instanceof LiveError)
    assert.equal(error.reason, 'live-active')
    return true
  })
  const live = f.published.at(-1) as LiveState
  assert.equal(live.type, 'live')
  assert.equal(live.live?.url, 'https://asciinema.example/s/9')
  assert.equal(live.live?.serverId, 'asciinema.org')
})

test('stopping ends the run the server was told about, not just the socket', async () => {
  const f = await fixture()
  await f.service.start(f.runtime, f.target, 'asciinema.org')
  const [socket] = f.sockets
  assert.deepEqual(await f.service.stop(f.runtime.id, f.target.windowId), { ok: true })
  assert.deepEqual(socket!.closed, { code: 1000, reason: 'ended' })
  const live = f.published.at(-1) as LiveState
  assert.equal(live.live, null)
  assert.deepEqual(await f.service.stop(f.runtime.id, f.target.windowId), {
    ok: false,
    reason: 'refused',
  })
})

test('a dropped socket resumes its run with the same token, and shows the screen again', async () => {
  const f = await fixture()
  await f.service.start(f.runtime, f.target, 'asciinema.org')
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
  assert.equal(f.sockets[1]!.url, 'wss://asciinema.example/ws/S/producer-2')
  const reopened = f.sockets[1]!
  const header = JSON.parse(reopened.sent[0]!) as { version: number }
  assert.equal(header.version, 3)
  // What was on screen during the gap is shown at once, so a viewer sees no blank window.
  const output = events(reopened).find(([, code]) => code === 'o')
  assert.match(output![2], /still here/u)
})

test('a server names no address but one Canvas can use', async () => {
  // A page of another scheme is not a link, and a socket of another scheme is not a socket.
  for (const answer of [
    { url: 'javascript:alert(1)', ws_producer_url: 'wss://asciinema.example/ws/S/t' },
    { url: 'https://asciinema.example/s/9', ws_producer_url: 'file:///etc/passwd' },
    { url: 'https://asciinema.example/s/9', ws_producer_url: 'http://asciinema.example/ws/S/t' },
  ]) {
    const f = await fixture()
    f.answer = answer
    await assert.rejects(
      f.service.start(f.runtime, f.target, 'asciinema.org'),
      (error: unknown) => {
        assert.ok(error instanceof LiveError)
        assert.equal(error.reason, 'live-refused')
        return true
      },
    )
    assert.equal(f.sockets.length, 0)
    await f.service.close()
  }
})

test('a server without a claimed credential streams nothing', async () => {
  const f = await fixture()
  const added = f.service.addServer('https://box.local:4000')
  assert.equal(added.authorized, false)
  await assert.rejects(f.service.start(f.runtime, f.target, added.id), (error: unknown) => {
    assert.ok(error instanceof LiveError)
    assert.equal(error.reason, 'live-unauthorized')
    return true
  })
})

test('a credential stays in Canvas: the browser sees a link and a yes or no', async () => {
  const f = await fixture()
  const { url } = f.service.authorize('asciinema.org')
  assert.match(url, /^https:\/\/asciinema\.org\/connect\/[0-9a-f-]{36}$/u)
  const [server] = f.service.servers()
  assert.equal(server!.id, 'asciinema.org')
  assert.equal(server!.authorized, true)
  assert.equal('installId' in server!, false)
  assert.equal(JSON.stringify(f.service.servers()).includes('installId'), false)
})

test('a server streaming a window keeps its credential until the stream ends', async () => {
  const f = await fixture()
  const first = f.service.authorize('asciinema.org').url
  await f.service.start(f.runtime, f.target, 'asciinema.org')
  assert.equal(f.service.servers()[0]!.streaming, true)
  const busy = (error: unknown) => {
    assert.ok(error instanceof LiveError)
    assert.equal(error.reason, 'live-server-busy')
    return true
  }
  assert.throws(() => f.service.reset('asciinema.org'), busy)
  assert.throws(() => f.service.removeServer('asciinema.org'), busy)
  await f.service.stop(f.runtime.id, f.target.windowId)
  assert.equal(f.service.servers()[0]!.streaming, false)
  // A reset forgets the credential and makes another: its owner claims the new link.
  const { url } = f.service.reset('asciinema.org')
  assert.notEqual(url, first)
  assert.match(url, /^https:\/\/asciinema\.org\/connect\/[0-9a-f-]{36}$/u)
  assert.equal(f.service.servers()[0]!.authorized, true)
})
