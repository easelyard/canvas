import { setTimeout as wait } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import { EventEmitter } from 'node:events'
import assert from 'node:assert/strict'
import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AssetStore } from './assets.ts'
import { createApp } from './app.ts'
import { Events, Latest } from './channels.ts'
import type { FrameData } from './herdr/wire.ts'
import { RecordingService, type RecordingTerminals } from './recording.ts'
import { Store, type Connection, type Runtime, type RuntimeConnection } from './state.ts'
import {
  LiveTerminal,
  type TerminalManager,
  type TerminalTarget,
  type WindowState,
} from './terminals.ts'
import type { Screen, TransportExit, WindowTransport } from './transport.ts'
import type { TerminalChannel } from './terminal-channels.ts'
import type { WindowMetadata } from '../shared/window-metadata.ts'
import type { CanvasNotification, NativeNotification } from '../shared/notification.ts'
import type { RecordingState } from '../shared/recording.ts'
import { blobFile } from './test-blobs.ts'
import { testConnectionId, testRuntimeId } from './test-ids.ts'
import { connectionRuntime } from './state.ts'

/** A native window that shows whatever grid a test gives it, as the herdr client would. */
function fakeWindow(connection: RuntimeConnection, target: TerminalTarget, cols = 20, rows = 3) {
  const channels = {
    screen: new Latest<Screen>(),
    painted: new Latest<WindowMetadata>(),
    metadata: new Latest<WindowMetadata>(),
    paneFocus: new Latest<string | undefined>(),
    snapshots: new Latest<void>(),
    copies: new Events<string>(),
    bells: new Events<string | undefined>(),
    notifications: new Events<NativeNotification>(),
    exit: new Latest<TransportExit>(),
  }
  const proc: WindowTransport = {
    ...channels,
    completionSnapshot: () => undefined,
    completionFence: async () => undefined,
    paneMap: async () => undefined,
    paneContext: () => undefined,
    paneAction: async () => undefined,
    write() {},
    resize() {},
    kill() {},
  }
  let closed = () => {}
  const viewer = new Viewer()
  const terminal = new LiveTerminal({
    connection,
    target,
    handle: { cleanup: async () => {} } as never,
    proc,
    size: { cols, rows },
    onClose: () => closed(),
  })
  const grid = (text: string, width = cols, height = rows): FrameData => ({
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
  // How many hold the window open now, as a recorder does.
  let held = 0
  const hold = terminal.hold.bind(terminal)
  terminal.hold = (closed) => {
    held++
    const holding = hold(closed)
    return {
      [Symbol.dispose]: () => {
        held--
        holding[Symbol.dispose]()
      },
    }
  }
  return {
    terminal,
    held: () => held,
    onClose: (listener: () => void) => (closed = listener),
    show: (text: string, width?: number, height?: number) =>
      channels.screen.set({ grid: grid(text, width, height), mouse: [] }),
    /** A grid whose every cell has colours of its own: about 40 bytes of output a cell. */
    showColours: (width: number, height: number) =>
      channels.screen.set({
        grid: {
          ...grid('', width, height),
          cells: Array.from({ length: width * height }, (_, index) => ({
            symbol: 'x',
            fg: (2 << 24) | ((index * 7919) & 0xffffff),
            bg: (2 << 24) | ((index * 104729) & 0xffffff),
            modifier: 0,
            skip: false,
            hyperlink: null,
          })),
        },
        mouse: [],
      }),
    describe: (name: string, status: WindowMetadata['status']) =>
      channels.metadata.set({
        id: target.windowId,
        name,
        status,
        panes: [{ id: 'pane', name: '1', active: true, status, agent: 'claude' }],
      }),
    exit: (reason?: 'removed') => channels.exit.set({ exitCode: 0, ...(reason ? { reason } : {}) }),
    /** Types as a browser on the window does; it joins the window first. */
    type: (data: string) => {
      if (!terminal.clients.has(viewer.channel)) terminal.join(viewer.channel)
      viewer.emit('message', { type: 'focus' })
      viewer.emit('message', { type: 'input', data })
    },
  }
}
/** A browser on the window, which types into it. */
class Viewer extends EventEmitter {
  view = `view-${randomUUID()}`
  attempt = 1
  maximized = false
  taken = 0
  readyState = 1
  bufferedAmount = 0
  send(_data: unknown, sent?: () => void) {
    if (sent) queueMicrotask(sent)
  }
  close() {
    this.readyState = 3
    this.emit('close')
  }
  get channel() {
    return this as unknown as TerminalChannel
  }
}

async function fixture(
  t: TestContext,
  options: { free?: () => number; quiet?: boolean; segmentMs?: number } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-recording-'))
  const store = new Store(join(root, 'canvas.db')),
    assets = new AssetStore(root, store)
  const connection = store.put<Connection>('connection', {
    id: randomUUID(),
    name: 'Server',
    transport: 'local',
  })
  const runtime: Runtime = {
    id: testRuntimeId(),
    connectionId: connection.id,
    name: 'Server',
    runtime: 'herdr',
  }
  store.put('runtime', runtime)
  const runtimeConnection: RuntimeConnection = connectionRuntime(connection, runtime)
  const target = { runtimeId: runtime.id, spaceId: 'space', windowId: 'window' }
  // Each open of a window that is not open makes a new one, as the native runtime would.
  const windows: ReturnType<typeof fakeWindow>[] = []
  let current: ReturnType<typeof fakeWindow> | undefined
  const published: RecordingState[] = []
  const states: WindowState[] = []
  let failOpen = false
  // While set, an open waits for it, as one over a slow connection does.
  let gate: Promise<void> | undefined
  const announced: Omit<CanvasNotification, 'id'>[] = []
  const terminals: RecordingTerminals = {
    opened: new Events<LiveTerminal>(),
    windowState: (state) => void states.push(state),
    announce: (notice) => void announced.push(notice),
    publish: async (_sourceId, _windowId, message) =>
      void published.push(message as RecordingState),
    async open() {
      await gate
      if (failOpen) throw new Error('unreachable')
      if (!current || current.terminal.closed) {
        const window = fakeWindow(runtimeConnection, target)
        window.onClose(() => {
          if (current === window) current = undefined
        })
        windows.push(window)
        current = window
        terminals.opened.emit(window.terminal)
        window.describe('Build', 'idle')
        if (!options.quiet) window.show('ready')
      }
      return current.terminal
    },
  } as RecordingTerminals & { opened: Events<LiveTerminal> }
  const make = (listing?: () => Promise<{ status: string; spaces: unknown[] }>) =>
    new RecordingService({
      store,
      assets,
      terminals,
      directory: join(root, 'recordings'),
      freeSpace: async () => options.free?.() ?? 1e12,
      resources: (listing ?? (async () => ({ status: 'offline', spaces: [] }))) as never,
      segmentMs: options.segmentMs ?? 150,
      tickMs: 25,
      reopenMs: [20],
    })
  const recordings = make()
  const app = createApp(
    store,
    { username: 'fixture', passwordHash: 'unused' },
    {
      notifications: { subscribe: () => ({ [Symbol.dispose]() {} }) },
    } as unknown as TerminalManager,
    { assets, recordings },
  )
  store.addSession('owner')
  t.after(async () => {
    await recordings.close()
    await assets.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  const request = (action: object) =>
    app.request(
      `http://localhost/api/runtimes/${runtime.id}/spaces/space/windows/window/recording`,
      {
        method: 'POST',
        headers: {
          Host: 'localhost',
          Authorization: 'Bearer owner',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(action),
      },
    )
  /** The saved recording: its header, and its events with their absolute times. */
  const cast = async (id: string) => {
    const asset = store.assets.get(id)!
    // Every saved recording is valid UTF-8, its segments joined wherever they were cut.
    const text = new TextDecoder('utf-8', { fatal: true }).decode(
      await readFile(blobFile(root, asset.files[0]!.current.hash)),
    )
    const [header, ...lines] = text.trimEnd().split('\n')
    let time = 0
    return {
      asset,
      text,
      header: JSON.parse(header!),
      events: lines.map((line) => {
        const [interval, code, data] = JSON.parse(line) as [number, string, string]
        time += interval
        return { interval, time, code, data }
      }),
    }
  }
  const window = () => current!
  return {
    root,
    store,
    assets,
    connection,
    runtime: runtimeConnection,
    target,
    recordings,
    make,
    request,
    cast,
    window,
    windows,
    published,
    states,
    failOpen: (value: boolean) => (failOpen = value),
    /** Holds every open until the returned release. */
    hold: () => {
      const { promise, resolve: release } = Promise.withResolvers<void>()
      gate = promise
      return () => {
        gate = undefined
        release()
      }
    },
  }
}
async function until(check: () => boolean | Promise<boolean>, label: string) {
  for (let i = 0; i < 400; i++) {
    if (await check()) return
    await wait(10)
  }
  assert.fail(label)
}
const directories = async (root: string) =>
  readdir(join(root, 'recordings')).catch(() => [] as string[])

test('a recording is saved as an Asset of its window: asciicast v3, input and markers', async (t) => {
  const f = await fixture(t)
  f.store.updateSettings({ terminalTheme: 'light' })
  assert.equal((await f.request({ action: 'start', mode: 'normal', input: true })).status, 200)
  f.store.updateSettings({ terminalTheme: 'dark' })
  assert.equal(
    (await f.request({ action: 'start', mode: 'dashcam', input: false })).status,
    409,
    'one recorder per window',
  )
  const window = f.window()
  assert.deepEqual(
    f.published.at(-1)?.recording && {
      mode: f.published.at(-1)!.recording!.mode,
      input: f.published.at(-1)!.recording!.input,
    },
    { mode: 'normal', input: true },
    'every viewer hears of it',
  )
  await wait(60)
  window.type('ls\r')
  window.show('ls output')
  window.describe('Build', 'working')
  f.recordings.mark(f.target.runtimeId, 'window', 'taken over')
  await wait(60)
  const stopped = await (await f.request({ action: 'stop', save: true })).json()
  assert.equal(stopped.ok, true)
  assert.equal(f.published.at(-1)?.recording, null)
  const { asset, header, events } = await f.cast(stopped.asset.id)
  assert.match(stopped.asset.name, /^Build \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.cast$/u)
  assert.deepEqual(
    [asset.files[0]!.path, asset.runtimeId, asset.windowId],
    [stopped.asset.name, f.target.runtimeId, 'window'],
  )
  assert.deepEqual(asset.provenance, { kind: 'recording', connection: 'Server', window: 'Build' })
  assert(asset.pushedAt, 'browsers announce it as they announce what terminals send')
  assert.equal(header.version, 3)
  assert.equal(header.term.theme.bg, '#f7f8fa')
  assert.deepEqual([header.term.cols, header.term.rows, header.title], [20, 3, 'Build'])
  assert.equal(events[0]!.interval, 0, 'it starts at its first event')
  assert.match(events[0]!.data, /\x1b\[2J/u, 'with a full frame')
  assert(events.some((event) => event.code === 'i' && event.data === 'ls\r'))
  assert(events.some((event) => event.code === 'o' && event.data.includes('ls output')))
  assert.deepEqual(
    events.filter((event) => event.code === 'm').map((event) => event.data),
    ['claude: working', 'taken over'],
  )
  for (const [index, event] of events.entries())
    assert(index === 0 || event.time >= events[index - 1]!.time, 'time never goes back')
  assert.deepEqual(await directories(f.root), [], 'its segments are gone once it is saved')
})

test('input is recorded only when asked, and each segment starts with a full frame', async (t) => {
  const f = await fixture(t)
  await f.request({ action: 'start', mode: 'normal', input: false })
  const window = f.window()
  window.type('secret\r')
  const [directory] = await directories(f.root)
  const segmentFiles = async () =>
    (await readdir(join(f.root, 'recordings', directory!))).filter((name) => name.endsWith('.seg'))
  let frame = 0
  await until(async () => {
    window.show(`中文 frame ${frame++}`)
    return (await segmentFiles()).length >= 3
  }, 'segments are written while it records')
  const segments = await segmentFiles()
  // Every segment after the first begins with a full frame; the newest may not be written yet.
  for (const name of segments.slice(1, -1)) {
    const [, first] = (await readFile(join(f.root, 'recordings', directory!, name), 'utf8')).split(
      '\n',
    )
    assert.match(JSON.parse(first!)[2], /\x1b\[2J/u, name)
  }
  const stopped = await (await f.request({ action: 'stop', save: true })).json()
  const { events } = await f.cast(stopped.asset.id)
  assert(!events.some((event) => event.code === 'i'))
  assert(!events.some((event) => event.data.includes('secret')))
})

test('a window resized while recorded says so, then shows itself whole at its new size', async (t) => {
  const f = await fixture(t)
  await f.request({ action: 'start', mode: 'normal', input: false })
  await wait(50)
  f.window().show('wider', 30, 4)
  await wait(50)
  const stopped = await (await f.request({ action: 'stop', save: true })).json()
  const { events } = await f.cast(stopped.asset.id)
  const resize = events.findIndex((event) => event.code === 'r')
  assert.equal(events[resize]?.data, '30x4')
  assert.match(events[resize + 1]!.data, /\x1b\[2J/u)
})

test('near its cap a recording says so; told to go on it passes it; else it stops and saves', async (t) => {
  // Rotating would repeat the large frame and take the recording straight past its cap.
  const f = await fixture(t, { segmentMs: Infinity })
  f.store.updateSettings({
    recording: {
      maxSeconds: 3600,
      maxBytes: 1024 * 1024,
      dashcamSeconds: 60,
      dashcamBytes: 1 << 20,
    },
  })
  await f.request({ action: 'start', mode: 'normal', input: false })
  // About 970 KiB of output: within the last tenth of a mebibyte.
  f.window().showColours(200, 120)
  await until(() => f.published.at(-1)?.recording?.nearCap === true, 'near its cap')
  assert.equal((await (await f.request({ action: 'unlimited' })).json()).ok, true)
  assert.deepEqual(
    [f.published.at(-1)?.recording?.nearCap, f.published.at(-1)?.recording?.unlimited],
    [undefined, true],
  )
  f.window().showColours(200, 150)
  await wait(150)
  assert(f.recordings.current(f.target.runtimeId, 'window'), 'it goes on past its cap')
  await f.request({ action: 'stop', save: true })

  await f.request({ action: 'start', mode: 'normal', input: false })
  f.window().showColours(200, 150)
  await until(() => !f.recordings.current(f.target.runtimeId, 'window'), 'stops at its cap')
  await until(
    () =>
      f.store.assets.views().filter((asset) => asset.provenance.kind === 'recording').length === 2,
    'and is saved',
  )
})

test('a disk without room for a save refuses a recording, and stops one in time to save it', async (t) => {
  let free = 1e12
  const f = await fixture(t, { free: () => free })
  free = 1024
  const refused = await f.request({ action: 'start', mode: 'normal', input: false })
  assert.equal(refused.status, 409)
  assert.equal((await refused.json()).code, 'recording-disk-full')
  free = 1e12
  await f.request({ action: 'start', mode: 'normal', input: false })
  f.window().show('almost full')
  await wait(50)
  // It stops while the disk still holds a copy of it and a reserve for everything else.
  free = 100 * 1024 * 1024
  await until(
    () => !f.recordings.current(f.target.runtimeId, 'window'),
    'stops before the disk fills',
  )
  await until(() => f.store.assets.views().length === 1, 'and is saved')
})

test('a dashcam keeps going: a clip is saved, it becomes a recording, or it stops saved or not', async (t) => {
  const f = await fixture(t)
  await f.request({ action: 'start', mode: 'dashcam', input: false })
  f.window().show('dashcam')
  await wait(60)
  const clip = await (await f.request({ action: 'clip' })).json()
  assert.equal(clip.ok, true)
  assert(f.recordings.current(f.target.runtimeId, 'window'), 'a clip leaves it running')
  assert((await f.cast(clip.asset.id)).text.includes('dashcam'))
  assert.equal((await (await f.request({ action: 'convert' })).json()).ok, true)
  assert.equal(f.published.at(-1)?.recording?.mode, 'normal')
  f.window().show('after')
  await wait(60)
  const saved = await (await f.request({ action: 'stop', save: true })).json()
  const { text } = await f.cast(saved.asset.id)
  assert(text.includes('dashcam') && text.includes('after'), 'its buffer is the head')

  await f.request({ action: 'start', mode: 'dashcam', input: false })
  await wait(30)
  assert.deepEqual(await (await f.request({ action: 'stop', save: false })).json(), {
    ok: true,
    discarded: true,
  })
  assert.deepEqual(await directories(f.root), [])
  assert.equal(f.store.assets.views().length, 2)
})

test('a recorded window stays open with no browser, and comes back after it is lost', async (t) => {
  const f = await fixture(t)
  await f.request({ action: 'start', mode: 'normal', input: false })
  const first = f.window()
  assert.equal(first.terminal.clients.size, 0)
  first.show('before')
  await wait(50)
  // The connection is lost, not the window: the recorder opens it again and goes on.
  first.exit()
  await until(() => f.windows.length === 2 && f.window()?.held() === 1, 'opened again')
  f.window().show('after')
  await wait(50)
  const stopped = await (await f.request({ action: 'stop', save: true })).json()
  const { text, events } = await f.cast(stopped.asset.id)
  assert(text.includes('before') && text.includes('after'))
  assert(!events.some((event) => event.code === 'x'))
})

test('a removed window ends its recording: saved with its exit, or a dashcam dropped', async (t) => {
  const f = await fixture(t)
  await f.request({ action: 'start', mode: 'normal', input: false })
  f.window().show('last words')
  await wait(50)
  f.window().exit('removed')
  await until(() => f.store.assets.views().length === 1, 'saved')
  const { events } = await f.cast(f.store.assets.views()[0]!.id)
  assert.equal(events.at(-1)?.code, 'x')
  await f.request({ action: 'start', mode: 'dashcam', input: false })
  await wait(30)
  f.window().exit('removed')
  await until(async () => !(await directories(f.root)).length, 'dropped')
  assert.equal(f.store.assets.views().length, 1)
  assert.equal(f.recordings.current(f.target.runtimeId, 'window'), null)
})

test('a restart saves a recording it interrupted and takes up a dashcam where it was', async (t) => {
  const f = await fixture(t)
  await f.request({ action: 'start', mode: 'dashcam', input: true })
  f.window().show('before restart')
  await wait(60)
  await f.recordings.close()
  assert.equal(f.store.assets.views().length, 0, 'a dashcam is kept, not saved')
  const next = f.make()
  t.after(() => next.close())
  await next.resume()
  await until(() => !!next.current(f.target.runtimeId, 'window'), 'it goes on')
  assert.deepEqual(
    [
      next.current(f.target.runtimeId, 'window')?.mode,
      next.current(f.target.runtimeId, 'window')?.input,
    ],
    ['dashcam', true],
  )
  f.window().show('after restart')
  await wait(60)
  const saved = await next.stop(f.target.runtimeId, 'window', true)
  assert(saved.ok && 'asset' in saved)
  const { text } = await f.cast(saved.asset.id)
  assert(text.includes('before restart') && text.includes('after restart'))

  // A crash leaves a normal recording on disk, as it was at that moment; the next start saves it.
  const crashed = f.make()
  await crashed.start(f.runtime, f.target, 'normal', false)
  f.window().show('crashed')
  const [directory] = await directories(f.root)
  const recording = join(f.root, 'recordings', directory!)
  await until(
    async () => (await readdir(recording)).some((name) => name.endsWith('.seg')),
    'it writes as it records',
  )
  await wait(100)
  const left = join(f.root, 'left')
  await cp(recording, left, { recursive: true })
  await crashed.close()
  await cp(left, recording, { recursive: true })
  const before = new Set(f.store.assets.views().map((asset) => asset.id))
  const after = f.make()
  t.after(() => after.close())
  await after.resume()
  const recovered = f.store.assets.views().filter((asset) => !before.has(asset.id))
  assert.equal(recovered.length, 1)
  assert((await f.cast(recovered[0]!.id)).text.includes('crashed'))
  assert.deepEqual(await directories(f.root), [])
})

test('a held window stays open with nobody watching until it is let go', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const store = new Store(':memory:')
  t.after(() => store.close())
  const connection: Connection = { id: testConnectionId(), name: 'S', transport: 'local' }
  const runtime: Runtime = {
    id: testRuntimeId(),
    connectionId: connection.id,
    name: 'S',
    runtime: 'herdr',
  }
  const runtimeConnection = connectionRuntime(connection, runtime)
  const window = fakeWindow(runtimeConnection, {
    runtimeId: runtime.id,
    spaceId: 's',
    windowId: 'w',
  })
  let removed: boolean | undefined
  const hold = window.terminal.hold((value) => (removed = value))
  window.terminal.closeWhenUnwatched()
  t.mock.timers.tick(60_000)
  assert.equal(window.terminal.closed, false)
  hold[Symbol.dispose]()
  t.mock.timers.tick(60_000)
  assert.equal(window.terminal.closed, true)
  assert.equal(removed, undefined, 'one let go is not told')
  const again = fakeWindow(runtimeConnection, {
    runtimeId: runtime.id,
    spaceId: 's',
    windowId: 'w',
  })
  again.terminal.hold((value) => (removed = value))
  again.exit('removed')
  assert.equal(removed, true)
})

test('a recording stopped while its window opens again lets the window go', async (t) => {
  const f = await fixture(t)
  await f.request({ action: 'start', mode: 'normal', input: false })
  await wait(40)
  const release = f.hold()
  f.window().exit()
  await wait(60)
  const stopped = await (await f.request({ action: 'stop', save: true })).json()
  assert.equal(stopped.ok, true)
  release()
  await until(() => f.windows.length === 2, 'the open finishes')
  await wait(30)
  assert.equal(f.windows[1]!.held(), 0, 'nothing holds the window it opened')
  assert.equal(f.recordings.current(f.target.runtimeId, 'window'), null)
})

test("a recording saved after its connection is removed keeps the connection's name", async (t) => {
  const f = await fixture(t)
  await f.request({ action: 'start', mode: 'normal', input: false })
  f.window().show('before removal')
  await wait(50)
  f.store.remove('connection', f.connection.id)
  f.window().exit()
  await until(() => f.store.assets.views().length === 1, 'saved')
  assert.deepEqual(f.store.assets.views()[0]!.provenance, {
    kind: 'recording',
    connection: 'Server',
    window: 'Build',
  })
})

test('a recording of nothing is saved as nothing', async (t) => {
  const f = await fixture(t, { quiet: true })
  await f.request({ action: 'start', mode: 'normal', input: false })
  assert.deepEqual(await (await f.request({ action: 'stop', save: true })).json(), {
    ok: true,
    discarded: true,
  })
  assert.equal(f.store.assets.views().length, 0)
  assert.deepEqual(await directories(f.root), [])
})

test('a recording stopped without saving is discarded like a dashcam', async (t) => {
  const f = await fixture(t, { quiet: true })
  await f.request({ action: 'start', mode: 'normal', input: false })
  f.window().show('discarded')
  await wait(30)
  assert.deepEqual(await (await f.request({ action: 'stop', save: false })).json(), {
    ok: true,
    discarded: true,
  })
  assert.equal(f.store.assets.views().length, 0)
  assert.deepEqual(await directories(f.root), [])
})
