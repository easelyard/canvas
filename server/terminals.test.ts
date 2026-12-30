import { setImmediate as tick, setTimeout as sleep } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serveTerminalChannels, TerminalSocket, type TerminalChannel } from './terminal-channels.ts'
import { CellMirror } from '../shared/cell-wire.ts'
import { gridText, mirrorText } from './test-grid.ts'
import { terminalInputChunks } from '../web/src/utils/terminal/terminal-input-chunks.ts'
import { pressedKey } from '../web/src/utils/terminal/terminal-input.ts'
import type { Connection, TerminalNode } from './model.ts'
import { Store } from './state.ts'
import { createTestRuntime } from './test-runtime.ts'
import { CompletionReads } from './completion-reads.ts'
import { LiveTerminal } from './live-terminal.ts'
import { SETTLE_QUIET_MS } from './paced-paste.ts'
import { TerminalManager } from './terminals.ts'
import type { Screen } from './transport.ts'
import type { WindowMetadata } from '../shared/window-metadata.ts'
import type { MouseArea } from '../shared/terminal-mouse.ts'
import { createSpace, createWindow, snapshot } from './runtimes.ts'
import { shellQuote } from './connection-command.ts'
import { registerTerminal, testCanvasId, testConnectionId } from './test-ids.ts'
import { fakeTransport, textGrid } from './test-window.ts'
import type { CanvasNotification } from '../shared/notification.ts'
import { herdrApiRequest } from './herdr/api.ts'
import { stubMachines } from './test-machines.ts'
import { dial } from './test-dial.ts'

// This host is the fixture's machine: the tests' runtimes discover and reach its own sockets.
stubMachines()

/** One cell message, as the browser's mirror stood after applying it. */
interface Cells {
  frame: boolean
  cols: number
  rows: number
  text: string
}
let lastView = 0
class Client extends EventEmitter {
  view = `view-${String(++lastView).padStart(5, '0')}`
  attempt = 1
  maximized = false
  taken = 0
  readyState = 1
  bufferedAmount = 0
  received: (string | Cells)[] = []
  mirror = new CellMirror()
  /** While set, cell messages stay in flight, as on a socket that cannot drain. */
  stalled?: (() => void)[]
  send(data: object | Uint8Array, sent?: () => void) {
    if (!(data instanceof Uint8Array)) this.received.push(JSON.stringify(data))
    else {
      const { frame } = this.mirror.apply(data)
      const { cols, rows } = this.mirror
      this.received.push({ frame, cols, rows, text: mirrorText(this.mirror).join('\n') })
    }
    if (sent) {
      if (this.stalled) this.stalled.push(sent)
      else queueMicrotask(sent)
    }
  }
  drain() {
    const sent = this.stalled ?? []
    this.stalled = undefined
    for (const done of sent) done()
  }
  close() {
    this.readyState = 3
    this.emit('close')
  }
  command(data: unknown) {
    this.emit('message', JSON.parse(JSON.stringify(data)))
  }
  get socket() {
    return this as unknown as TerminalChannel
  }
}

const messages = (client: Client) =>
  client.received
    .filter((data): data is string => typeof data === 'string')
    .map((data) => JSON.parse(data))
const presentation = (client: Client) =>
  messages(client)
    .filter((item) => item.type === 'presentation')
    .at(-1)
const cells = (values: readonly (string | Cells)[]) =>
  values.filter((data): data is Cells => typeof data !== 'string')
const size = (client: Client) => ({ cols: client.mirror.cols, rows: client.mirror.rows })
async function waitFor(check: () => boolean | Promise<boolean>, label: string) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return
    await sleep(25)
  }
  assert.fail(label)
}

async function fixture(
  t: TestContext,
  /** `probe` runs a raw input recorder, which echoes unless `quiet`, in place of a shell. */
  options: { probe?: boolean; quiet?: boolean } = {},
) {
  const binary = process.env.CANVAS_TEST_HERDR_SERVER_BINARY
  if (!binary) {
    t.skip('Set CANVAS_TEST_HERDR_SERVER_BINARY to an unmodified upstream server')
    return
  }
  const root = mkdtempSync(join(tmpdir(), 'cv-terminal-'))
  const config = join(root, 'config'),
    state = join(root, 'state'),
    bytes = join(root, 'input.bin')
  const prompt = 'CANVAS_TEST_SHELL>'
  let shell = process.env.CANVAS_TEST_SHELL || '/bin/sh'
  if (options.probe) {
    shell = join(root, 'receiver')
    writeFileSync(
      shell,
      `#!/usr/bin/python3\nimport os,tty\ntty.setraw(0)\nprint('\\x1b[?1003h${options.quiet ? '\\x1b[?2004h' : ''}READY',flush=True)\nwith open(${JSON.stringify(bytes)},'ab',buffering=0) as output:\n while True:\n  data=os.read(0,4096)\n  if not data: break\n  output.write(data)\n${options.quiet ? '' : "  print('HEX:'+data.hex(),flush=True)\n"}`,
      { mode: 0o700 },
    )
  }
  for (const flavor of ['herdr', 'herdr-dev']) {
    mkdirSync(join(config, flavor), { recursive: true })
    writeFileSync(
      join(config, flavor, 'config.toml'),
      `onboarding = false\n[terminal]\ndefault_shell = ${JSON.stringify(shell)}\nshell_mode = "non_login"\n`,
    )
  }
  const env = {
    PATH: process.env.PATH!,
    HOME: root,
    USER: process.env.USER || 'fixture',
    SHELL: shell,
    PS1: `${prompt} `,
    TERM: 'xterm-256color',
    LANG: 'C.UTF-8',
    XDG_CONFIG_HOME: config,
    XDG_STATE_HOME: state,
  }
  const session = 'terminal-test'
  const machineConnection: Connection = {
    id: testConnectionId(),
    name: 'Fixture',
    transport: 'local',
  }
  const server = spawn(binary, ['--session', session, 'server'], { env, stdio: 'ignore' })
  const store = new Store(join(root, 'canvas.db'))
  store.saveConnection(machineConnection)
  const runtime = createTestRuntime(store, machineConnection, {
    name: 'Fixture herdr',
    herdrSession: session,
    herdrSocket: join(config, 'herdr/sessions', session, 'herdr.sock'),
  })
  const reads = new CompletionReads(store)
  let normalSize = { cols: 100, rows: 30 }
  const manager = new TerminalManager({ store, reads, normalSize: () => normalSize })
  const setNormalSize = (cols: number, rows: number) => {
    normalSize = { cols, rows }
    manager.refreshNormalSizes()
  }
  t.after(async () => {
    await manager.closeAll()
    try {
      execFileSync(binary, ['--session', session, 'server', 'stop'], {
        env,
        stdio: 'ignore',
        timeout: 5000,
      })
    } catch {}
    server.kill()
    if (server.exitCode === null && server.signalCode === null)
      await new Promise<void>((resolve) => {
        server.once('exit', () => resolve())
        setTimeout(() => {
          server.kill('SIGKILL')
          resolve()
        }, 1500).unref()
      })
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  await waitFor(
    async () => (await snapshot(runtime)).status === 'online',
    'isolated herdr server did not start',
  )
  await createSpace(runtime, 'Synthetic')
  const space = (await snapshot(runtime)).spaces.find((item) => item.name === 'Synthetic')!
  const nativeTabId = space.terminals[0]!.id
  const target = {
    terminalId: registerTerminal(store, runtime.id, nativeTabId, space.id),
    nativeSpaceId: space.id,
    nativeTabId,
  }
  const text = async () => {
    const terminal = await manager.entries.get(target.terminalId)
    return terminal?.grid ? gridText(terminal.grid).join('\n') : ''
  }
  const ready = () =>
    waitFor(
      async () => (await text()).includes(options.probe ? 'READY' : prompt),
      'native pane was not ready',
    )
  let sequence = 0
  const shellResult = async (client: Client, command: string) => {
    const path = join(root, `result-${sequence++}`)
    client.command({ type: 'input', data: `${command} > ${shellQuote(path)}\r` })
    await waitFor(
      () => existsSync(path) && readFileSync(path, 'utf8').length > 0,
      'shell result was not written',
    )
    return readFileSync(path, 'utf8').trim()
  }
  const assertSize = async (client: Client, cols: number, rows: number) => {
    await waitFor(
      () => size(client).cols === cols && size(client).rows === rows,
      'client viewport did not reach requested size',
    )
    assert.equal(
      await shellResult(client, 'stty size'),
      `${rows} ${cols - 1}`,
      'native pane does not fill its viewport except its scrollbar column',
    )
  }
  const reportAgent = (paneId: string, state: 'working' | 'idle' | 'blocked') =>
    execFileSync(
      binary,
      [
        '--session',
        session,
        'pane',
        'report-agent',
        paneId,
        '--source',
        'canvas-test',
        '--agent',
        'pi',
        '--state',
        state,
      ],
      { env, stdio: 'ignore', timeout: 5000 },
    )
  const notify = async (title: string) => {
    let result: Record<string, unknown>
    await waitFor(async () => {
      result = await herdrApiRequest(() => dial(runtime.herdrSocket!), 'notification.show', {
        title,
        body: 'Synthetic body',
      })
      return result.reason !== 'rate_limited'
    }, 'native notification API remained rate-limited')
    return result!
  }
  return {
    bytes,
    manager,
    store,
    connection: runtime,
    machineConnection,
    target,
    shellResult,
    assertSize,
    ready,
    text,
    reportAgent,
    notify,
    setNormalSize,
  }
}

test('one existing native endpoint per connection delivers live notifications across viewers, owner closure and reconnect', async (t) => {
  const f = await fixture(t)
  if (!f) return
  const first = new Client(),
    duplicateView = new Client(),
    siblingView = new Client()
  const events: CanvasNotification[] = []
  const subscription = f.manager.notifications.subscribe((value) => events.push(value))
  await f.manager.connect(f.target.terminalId, first.socket)
  await f.manager.connect(f.target.terminalId, duplicateView.socket)
  const sibling = await createWindow(f.connection, f.target.nativeSpaceId, 'Sibling')
  await f.manager.connect(
    registerTerminal(f.store, f.connection.id, sibling.windowId, sibling.spaceId),
    siblingView.socket,
  )
  assert.equal(
    f.manager.entries.size,
    2,
    'notifications must not create an additional native attachment',
  )
  assert.equal((await f.notify('First event')).shown, true)
  await waitFor(() => events.length === 1, 'native notification was not delivered')
  await sleep(80)
  assert.equal(
    events.length,
    1,
    'connection-wide native broadcast was duplicated per window/viewer',
  )
  assert.deepEqual(
    { ...events[0], id: undefined },
    {
      id: undefined,
      connectionId: f.machineConnection.id,
      runtimeId: f.connection.id,
      kind: 'custom',
      title: 'First event',
      body: 'Synthetic body',
    },
  )

  await (await f.manager.entries.get(f.target.terminalId))!.close()
  assert.equal((await f.notify('Promoted endpoint')).shown, true)
  await waitFor(
    () => events.length === 2,
    'remaining endpoint did not take over notification intake',
  )
  assert.equal(events[1]!.title, 'Promoted endpoint')
  assert.notEqual(events[0]!.id, events[1]!.id)

  await f.manager.closeConnection(f.machineConnection.id)
  assert.equal((await f.notify('Disconnected event')).shown, false)
  const reconnected = new Client()
  await f.manager.connect(f.target.terminalId, reconnected.socket)
  await sleep(80)
  assert.equal(events.length, 2, 'reconnect replayed a notification from before attachment')
  assert.equal((await f.notify('Reconnected event')).shown, true)
  await waitFor(
    () => events.length === 3,
    'reconnected connection did not deliver its next live event',
  )
  assert.equal(events[2]!.title, 'Reconnected event')
  subscription[Symbol.dispose]()
  assert.equal((await f.notify('Disposed event')).shown, true)
  await sleep(80)
  assert.equal(events.length, 3)
})

test('native agent metadata reaches both viewers and late joiners without resource polling or a second attachment', async (t) => {
  const f = await fixture(t)
  if (!f) return
  const notifications: CanvasNotification[] = []
  f.manager.notifications.subscribe((value) => notifications.push(value))
  const first = new Client(),
    second = new Client(),
    late = new Client()
  const metadata = (client: Client) =>
    messages(client)
      .filter((message) => message.type === 'metadata')
      .at(-1)?.window
  await f.manager.connect(f.target.terminalId, first.socket)
  await f.manager.connect(f.target.terminalId, second.socket)
  await f.ready()
  await waitFor(
    () => !!metadata(first)?.panes.length && !!metadata(second),
    'initial native metadata was not replayed',
  )
  second.command({ type: 'focus' })
  second.command({ type: 'input', data: '\x1b[O' })
  const paneId = metadata(first).panes[0].id
  f.reportAgent(paneId, 'working')
  await waitFor(
    () => metadata(first)?.status === 'working' && metadata(second)?.status === 'working',
    'working metadata was not pushed',
  )
  f.reportAgent(paneId, 'idle')
  await waitFor(
    () => metadata(first)?.status === 'done' && metadata(second)?.status === 'done',
    'unseen completion was not pushed',
  )
  await waitFor(
    () => notifications.some((value) => value.kind === 'done'),
    'native completion notification was not pushed',
  )
  const done = notifications.find((value) => value.kind === 'done')!
  assert.deepEqual(
    [done.connectionId, done.terminalId, done.paneId],
    [f.machineConnection.id, f.target.terminalId, paneId],
  )
  second.command({ type: 'focus' })
  await sleep(100)
  assert.equal(
    metadata(first).status,
    'done',
    'controller ownership incorrectly acknowledged native work',
  )
  const started = performance.now()
  second.command({ type: 'input', data: '\x1b[I' })
  second.command({ type: 'completion-fence', generation: 1 })
  await waitFor(
    () =>
      messages(second).some(
        (message) =>
          message.type === 'completion-frame' &&
          message.generation === 1 &&
          message.focusedPaneId === paneId &&
          !!message.completion,
      ),
    'completion frame before read',
  )
  second.command({
    type: 'completion-read',
    generation: 1,
    paneId,
    ...metadata(second).panes.find((pane: { id: string }) => pane.id === paneId).completion,
  })
  await waitFor(
    () => metadata(first)?.status === 'idle' && metadata(second)?.status === 'idle',
    'native focus acknowledgement was not pushed',
  )
  t.diagnostic(
    `Native done-to-idle metadata reached both viewers in ${Math.round(performance.now() - started)}ms without resource polling`,
  )
  await f.manager.connect(f.target.terminalId, late.socket)
  assert.deepEqual(metadata(late), metadata(second))
  assert.equal(f.manager.entries.size, 1, 'metadata opened another native attachment')
  assert.equal(
    await f.shellResult(second, "printf '\\033]0;Live title\\007' >&2; printf ready"),
    'ready',
  )
  // Herdr 0.9.5 can coalesce a title-only change; an agent report explicitly
  // publishes its current snapshot, whose title must reach every viewer.
  f.reportAgent(paneId, 'working')
  await waitFor(
    () => metadata(first)?.panes[0].terminalTitle === 'Live title',
    'native title snapshot was not pushed',
  )
  assert.equal(metadata(second).panes[0].terminalTitle, 'Live title')
  f.reportAgent(paneId, 'blocked')
  await waitFor(
    () => notifications.some((value) => value.kind === 'attention'),
    'native attention notification was not pushed',
  )
  assert.equal(notifications.find((value) => value.kind === 'attention')!.paneId, paneId)
})

test('native shell EOF removes every viewer of a maximized window without a reconnect status', async (t) => {
  const f = await fixture(t)
  if (!f) return
  const first = new Client(),
    maximized = new Client()
  const sibling = await createWindow(f.connection, f.target.nativeSpaceId, 'Still running')
  await f.manager.connect(f.target.terminalId, first.socket)
  await f.manager.connect(f.target.terminalId, maximized.socket)
  await f.ready()
  maximized.command({ type: 'focus-resize-begin', token: randomUUID(), cols: 130, rows: 40 })
  await waitFor(() => size(maximized).cols === 130, 'maximized viewport did not settle')
  maximized.command({ type: 'input', data: '\x04' })
  await waitFor(
    () => first.readyState === 3 && maximized.readyState === 3,
    'confirmed native EOF did not retire both viewers',
  )
  for (const client of [first, maximized]) {
    assert.equal(messages(client).at(-1)?.status, 'removed')
    assert.equal(
      messages(client).some((message) => ['closed', 'error'].includes(message.status)),
      false,
    )
  }
  await waitFor(() => f.manager.entries.size === 0, 'native cleanup did not finish')
  const resources = await snapshot(f.connection)
  assert.equal(resources.status, 'online')
  const windows = resources.spaces.flatMap((space) => space.terminals)
  assert.equal(
    windows.some((window) => window.id === f.target.nativeTabId),
    false,
  )
  assert.equal(
    windows.some((window) => window.id === sibling.windowId),
    true,
    'EOF stopped another native window',
  )
})

test('a held terminal cannot reopen after its tab disappeared without a watcher', async (t) => {
  const f = await fixture(t)
  if (!f) return
  const { terminalId, nativeTabId } = f.target
  await herdrApiRequest(() => dial(f.connection.herdrSocket!), 'tab.close', { tab_id: nativeTabId })
  await assert.rejects(f.manager.open(terminalId))
  assert.equal(f.store.directory.find(terminalId), undefined)
})

test('clean transport detachment remains reconnectable while its native tab exists', async (t) => {
  const f = await fixture(t)
  if (!f) return
  const first = new Client()
  await f.manager.connect(f.target.terminalId, first.socket)
  await f.ready()
  const terminal = (await f.manager.entries.get(f.target.terminalId))!
  terminal.proc.kill()
  await waitFor(
    () => first.readyState === 3 && f.manager.entries.size === 0,
    'transport did not detach',
  )
  assert.equal(messages(first).at(-1)?.status, 'closed')
  assert.equal(
    messages(first).some((message) => message.status === 'removed'),
    false,
  )
  const second = new Client()
  await f.manager.connect(f.target.terminalId, second.socket)
  await f.ready()
  assert.equal(
    messages(second)
      .filter((message) => message.type === 'status')
      .at(-1)?.status,
    'connected',
  )
  assert.equal(f.manager.entries.size, 1)
})

function addWindowReferences(store: Store, terminalId: string) {
  const node: TerminalNode = {
    id: terminalId,
    type: 'terminal',
    x: 0,
    y: 0,
    width: 900,
    height: 600,
  }
  store.canvases.save({ id: testCanvasId(), name: 'First', nodes: [node] })
  store.canvases.save({
    id: testCanvasId(),
    name: 'Second',
    nodes: [node],
  })
  store.canvases.setWindowSize(terminalId, { width: 900, height: 600 })
}

test('a confirmed exit during logical Canvas focus removes every reference for EOF and an external close', async (t) => {
  for (const method of ['eof', 'external'])
    await t.test(method, async (t) => {
      const f = await fixture(t)
      if (!f) return
      addWindowReferences(f.store, f.target.terminalId)
      const controller = new Client(),
        focusedPeer = new Client()
      await f.manager.connect(f.target.terminalId, controller.socket)
      await f.manager.connect(f.target.terminalId, focusedPeer.socket)
      await f.ready()
      focusedPeer.command({ type: 'view-visible', visible: true, focused: true })
      assert.equal(
        (await f.manager.entries.get(f.target.terminalId))!.controller,
        controller.socket,
        'logical focus must not take input ownership',
      )
      assert(
        f.store.snapshot().windowReads[f.target.terminalId],
        'starting read focus records the window',
      )
      if (method === 'external')
        await herdrApiRequest(() => dial(f.connection.herdrSocket!), 'tab.close', {
          tab_id: f.target.nativeTabId,
        })
      else controller.command({ type: 'input', data: '\x04' })
      await waitFor(
        () => controller.readyState === 3 && focusedPeer.readyState === 3,
        'native exit did not reach both clients',
      )
      assert(f.store.canvases.list().every((canvas) => canvas.nodes.length === 0))
      assert.equal(f.store.snapshot().windowSizes[f.target.terminalId], undefined)
      assert.equal(f.store.snapshot().windowReads[f.target.terminalId], undefined)
    })
})

test('native removal from a replaced endpoint and unconfirmed transport closure preserve references', async (t) => {
  for (const mode of ['replacement', 'transport'])
    await t.test(mode, async (t) => {
      const f = await fixture(t)
      if (!f) return
      addWindowReferences(f.store, f.target.terminalId)
      const client = new Client()
      await f.manager.connect(f.target.terminalId, client.socket)
      await f.ready()
      client.command({ type: 'view-visible', visible: true, focused: true })
      const terminal = (await f.manager.entries.get(f.target.terminalId))!
      if (mode === 'replacement')
        f.store.saveRuntime({ ...f.connection, herdrSocket: '/replacement/herdr.sock' })
      const before = f.store.snapshot()
      if (mode === 'replacement')
        await herdrApiRequest(() => dial(f.connection.herdrSocket!), 'tab.close', {
          tab_id: f.target.nativeTabId,
        })
      else terminal.proc.kill()
      await waitFor(() => client.readyState === 3, 'transport did not finish')
      assert.deepEqual(f.store.snapshot().canvases, before.canvases)
      assert.deepEqual(f.store.snapshot().windowSizes, before.windowSizes)
      assert.equal(messages(client).at(-1)?.status, mode === 'replacement' ? 'removed' : 'closed')
    })
})

test('a narrow maximized viewport reaches the native pane exactly and restores its original grid', async (t) => {
  const f = await fixture(t)
  if (!f) return
  const owner = new Client(),
    peer = new Client()
  await f.manager.connect(f.target.terminalId, owner.socket)
  await f.manager.connect(f.target.terminalId, peer.socket)
  await f.ready()
  const terminal = (await f.manager.entries.get(f.target.terminalId))!
  const token = randomUUID()
  owner.command({ type: 'focus-resize-begin', token, cols: 14, rows: 3 })
  assert.deepEqual(terminal.geometry.current, { cols: 14, rows: 3 })
  await f.assertSize(owner, 14, 3)
  assert.equal(presentation(peer).owned, false)
  owner.command({ type: 'focus-resize-update', token, cols: '20', rows: null })
  assert.deepEqual(
    terminal.geometry.current,
    { cols: 14, rows: 3 },
    'non-numeric dimensions changed the grid',
  )
  owner.command({ type: 'focus-resize-end', token })
  await waitFor(
    () => presentation(owner)?.maximized === false && presentation(peer)?.maximized === false,
    'narrow maximization did not restore both viewers',
  )
  await f.assertSize(owner, 100, 30)
  assert.deepEqual(size(peer), { cols: 100, rows: 30 })
  assert.equal(f.manager.entries.size, 1)
})

test('shared native terminals give late viewers the current screen, retain last resize and close without stopping herdr', async (t) => {
  const f = await fixture(t)
  if (!f) return
  const { manager, connection, target } = f
  const first = new Client(),
    second = new Client()
  await manager.connect(target.terminalId, first.socket)
  await f.ready()
  first.command({ type: 'input', data: "printf 'SHARED_%s\\n' SCREEN\r" })
  await waitFor(
    async () => (await f.text()).includes('SHARED_SCREEN'),
    'first viewer received no output',
  )
  await manager.connect(target.terminalId, second.socket)
  assert.equal(manager.entries.size, 1)
  assert.deepEqual(
    cells(second.received).map((value) => value.frame),
    [true],
    'a late viewer starts from one frame',
  )
  assert.ok(
    mirrorText(second.mirror).join('\n').includes('SHARED_SCREEN'),
    'late viewer received no screen',
  )
  assert.deepEqual(mirrorText(second.mirror), mirrorText(first.mirror))
  assert.deepEqual(second.mirror.cursor, first.mirror.cursor)
  assert.ok(messages(second).some((item) => item.readOnly === true))
  second.command({ type: 'focus' })
  assert.ok(messages(first).some((item) => item.readOnly === true))
  first.readyState = 2
  first.command({ type: 'focus' })
  first.command({ type: 'input', data: "printf 'BLOCKED_%s\\n' INPUT\r" })
  second.command({ type: 'input', data: "printf 'ALLOWED_%s\\n' INPUT\r" })
  await waitFor(
    async () => (await f.text()).includes('ALLOWED_INPUT'),
    'controller input did not arrive',
  )
  assert.ok(!(await f.text()).includes('BLOCKED_INPUT'))
  for (let cols = 110; cols <= 132; cols++) f.setNormalSize(cols, 42)
  await f.assertSize(second, 132, 42)
  second.command({ type: 'input', data: 'seq 1 40000\r' })
  await manager.closeAll()
  await assert.rejects(
    manager.connect(target.terminalId, new Client().socket),
    /service is closing/,
  )
  assert.equal(manager.entries.size, 0)
  assert.equal(
    (await snapshot(connection)).spaces.find((item) => item.id === target.nativeSpaceId)
      ?.terminals[0]?.id,
    target.nativeTabId,
  )
})

test("built-in keyboard chords reach a native pane as that program's own keys", async (t) => {
  const f = await fixture(t, { probe: true })
  if (!f) return
  const { manager, target } = f,
    client = new Client()
  await manager.connect(target.terminalId, client.socket)
  await f.ready()
  const expected = Buffer.from('\x1f\x03\x1bx\b')
  for (const [key, modifiers] of [
    ['/', { ctrl: true }],
    ['c', { ctrl: true }],
    ['x', { alt: true }],
    ['Backspace', { ctrl: true }],
  ] as const)
    client.command({ type: 'input', data: pressedKey(key, modifiers) })
  await waitFor(
    () => existsSync(f.bytes) && readFileSync(f.bytes).length >= expected.length,
    'chords did not arrive',
  )
  assert.deepEqual(readFileSync(f.bytes), expected)
})

test('explicit native right and middle input preserve Unicode paste bytes without duplicate insertion', async (t) => {
  const f = await fixture(t, { probe: true, quiet: true })
  if (!f) return
  const client = new Client()
  await f.manager.connect(f.target.terminalId, client.socket)
  await f.ready()
  const right = Buffer.from('\x1b[M"%#\x1b[M#%#')
  client.command({ type: 'input', data: '\x1b[<2;5;3M\x1b[<2;5;3m' })
  const body = '合成剪贴板 😀 literal \\u4e3a\tsecond line\rnext'
  const pasted = `\x1b[200~${body}\x1b[201~`
  client.command({ type: 'input', data: pasted })
  await waitFor(
    () =>
      existsSync(f.bytes) &&
      readFileSync(f.bytes).length >= right.length + Buffer.byteLength(pasted),
    'Unicode paste did not reach the isolated receiver',
  )
  assert.deepEqual(
    readFileSync(f.bytes),
    Buffer.concat([right, Buffer.from(pasted)]),
    'explicit right-click has one press/release, and paste neither escapes nor unescapes Unicode',
  )
  client.command({ type: 'input', data: '\x1b[<1;5;3M\x1b[<1;5;3m' })
  const middle = Buffer.from('\x1b[M!%#\x1b[M#%#')
  await waitFor(
    () => readFileSync(f.bytes).length >= right.length + Buffer.byteLength(pasted) + middle.length,
    'native middle button did not reach the receiver',
  )
  assert.deepEqual(
    readFileSync(f.bytes),
    Buffer.concat([right, Buffer.from(pasted), middle]),
    'middle input is one native press/release without a duplicate paste',
  )
})

test('a 200000-code-unit note reaches the native pane intact in bounded chunks and one paste bracket pair', async (t) => {
  const f = await fixture(t, { probe: true, quiet: true })
  if (!f) return
  const client = new Client()
  await f.manager.connect(f.target.terminalId, client.socket)
  await f.ready()
  const body = '中文😀\0\t\n\r"\\'.repeat(20_000)
  assert.equal(body.length, 200_000)
  const input = `\x1b[200~${body}\x1b[201~`,
    expected = Buffer.from(input)
  for (const data of terminalInputChunks(input)) {
    assert(Buffer.byteLength(JSON.stringify({ type: 'input', data })) < 128 * 1024)
    client.command({ type: 'input', data })
  }
  await waitFor(
    () => existsSync(f.bytes) && readFileSync(f.bytes).length >= expected.length,
    'long note bytes were dropped',
  )
  assert.deepEqual(
    readFileSync(f.bytes),
    expected,
    'native paste was truncated, Unicode was split, or Enter/brackets were duplicated',
  )
})

test('shared completion reads follow native frame fences and persist without controlling terminal input', async (t) => {
  const f = await fixture(t)
  if (!f) return
  const first = new Client(),
    peer = new Client()
  await f.manager.connect(f.target.terminalId, first.socket)
  await f.manager.connect(f.target.terminalId, peer.socket)
  await f.ready()
  const resource = await snapshot(f.connection),
    paneId = resource.spaces.find((space) => space.id === f.target.nativeSpaceId)!.terminals[0]!
      .panes[0]!.id
  f.reportAgent(paneId, 'working')
  await waitFor(
    () =>
      messages(first).some(
        (message) =>
          message.type === 'metadata' &&
          message.window.panes.some(
            (pane: { id: string; status: string }) =>
              pane.id === paneId && pane.status === 'working',
          ),
      ),
    'working state arrives',
  )
  f.reportAgent(paneId, 'idle')
  await waitFor(
    () =>
      messages(peer).some(
        (message) =>
          message.type === 'completion-frame' &&
          message.focusedPaneId === paneId &&
          !!message.completion,
      ),
    'native completion fence arrives',
  )
  const frame = messages(peer)
    .filter((message) => message.type === 'completion-frame')
    .at(-1)
  const token = frame.completion
  assert(token)
  assert.equal(
    messages(peer)
      .filter((message) => message.type === 'status')
      .at(-1).readOnly,
    true,
  )
  peer.command({
    type: 'completion-read',
    generation: 0,
    paneId,
    ...token,
    sequence: token.sequence + 1,
  })
  assert.equal(
    f.store.get<{ read: Record<string, number> }>('completion-read', f.connection.id)?.read[paneId],
    undefined,
    'a fabricated future sequence is rejected',
  )
  peer.command({ type: 'view-visible', visible: false })
  peer.command({ type: 'completion-read', generation: 0, paneId, ...token })
  assert.equal(
    f.store.get<{ read: Record<string, number> }>('completion-read', f.connection.id)?.read[paneId],
    undefined,
    'hidden views cannot acknowledge',
  )
  peer.command({ type: 'view-visible', visible: true })
  await waitFor(
    () => messages(peer).filter((message) => message.type === 'completion-frame').length > 1,
    'resumed view receives a new frame fence',
  )
  await sleep(20)
  peer.command({ type: 'completion-read', generation: 0, paneId, ...token })
  await waitFor(
    () =>
      messages(first)
        .filter((message) => message.type === 'metadata')
        .at(-1)
        ?.window.panes.find((pane: { id: string }) => pane.id === paneId)?.status === 'idle',
    'other viewer observes shared acknowledgement',
  )
  const record = f.store.get<{ read: Record<string, number> }>('completion-read', f.connection.id)!
  assert.equal(record.read[paneId], token.sequence)
  assert.equal(
    messages(peer)
      .filter((message) => message.type === 'status')
      .at(-1).readOnly,
    true,
    'viewing does not take input control',
  )
})

test('a completion under a takeover stays unread until the window is released', async (t) => {
  const f = await fixture(t)
  if (!f) return
  let locked = false
  f.manager.windowState({
    message: () => ({ type: 'automation' }),
    locksInput: (terminalId) => locked && terminalId === f.target.terminalId,
  })
  const client = new Client()
  await f.manager.connect(f.target.terminalId, client.socket)
  await f.ready()
  const resource = await snapshot(f.connection),
    paneId = resource.spaces.find((space) => space.id === f.target.nativeSpaceId)!.terminals[0]!
      .panes[0]!.id
  f.reportAgent(paneId, 'working')
  await waitFor(
    () =>
      messages(client).some(
        (message) =>
          message.type === 'metadata' &&
          message.window.panes.some(
            (pane: { id: string; status: string }) =>
              pane.id === paneId && pane.status === 'working',
          ),
      ),
    'working state arrives',
  )
  f.reportAgent(paneId, 'idle')
  await waitFor(
    () =>
      messages(client).some(
        (message) =>
          message.type === 'completion-frame' &&
          message.focusedPaneId === paneId &&
          !!message.completion,
      ),
    'completion frame arrives',
  )
  const frame = messages(client)
    .filter((message) => message.type === 'completion-frame')
    .at(-1)
  const token = frame.completion
  assert(token)
  locked = true
  f.manager.publish(f.target.terminalId, { type: 'automation' })
  client.command({ type: 'completion-read', generation: 0, paneId, ...token })
  await sleep(20)
  assert.equal(
    f.store.get<{ read: Record<string, number> }>('completion-read', f.connection.id)?.read[paneId],
    undefined,
    'a held window cannot be read by people',
  )
  locked = false
  f.manager.publish(f.target.terminalId, { type: 'automation' })
  client.command({ type: 'completion-read', generation: 0, paneId, ...token })
  await waitFor(
    () =>
      f.store.get<{ read: Record<string, number> }>('completion-read', f.connection.id)?.read[
        paneId
      ] === token.sequence,
    'the completion is readable after release',
  )
})

// A read says the user saw a completion; input after it, which the browser may send before the
// read arrives (typing on as the agent finishes), cannot undo that. The completion's own identity
// (boot and turn) decides what is read, so any input leaves the painted frame readable.
test('initial completed panes remain unread without replaying notifications, then a new completion notifies once', async (t) => {
  const f = await fixture(t)
  if (!f) return
  const resource = await snapshot(f.connection),
    paneId = resource.spaces.find((space) => space.id === f.target.nativeSpaceId)!.terminals[0]!
      .panes[0]!.id
  f.reportAgent(paneId, 'working')
  f.reportAgent(paneId, 'idle')
  const events: CanvasNotification[] = []
  f.manager.notifications.subscribe((event) => events.push(event))
  const client = new Client()
  await f.manager.connect(f.target.terminalId, client.socket)
  await f.ready()
  const current = () =>
    messages(client)
      .filter((message) => message.type === 'metadata')
      .at(-1)
      ?.window.panes.find((pane: { id: string }) => pane.id === paneId)
  await waitFor(() => !!current()?.completion, 'initial completion is represented')
  assert.equal(current().status, 'done')
  assert.equal(events.filter((event) => event.kind === 'done').length, 0)
  const initial = current().completion.sequence
  f.reportAgent(paneId, 'working')
  await waitFor(() => current()?.status === 'working', 'new task starts')
  f.reportAgent(paneId, 'idle')
  await waitFor(
    () =>
      events.some(
        (event) => event.kind === 'done' && event.completion && event.completion.sequence > initial,
      ),
    'new completion has its own notification evidence',
  )
  assert.equal(events.filter((event) => event.kind === 'done').length, 1)
})

/** A herdr client stand-in that shows whatever grid a test gives it. */
function fakeWindow(cols = 8, rows = 2, inputLocked?: () => boolean) {
  const { channels, proc } = fakeTransport()
  const sizes: { cols: number; rows: number }[] = [],
    writes: string[] = [],
    counts = { reads: 0 }
  proc.write = (data) => void writes.push(String(data))
  proc.resize = (cols, rows) => void sizes.push({ cols, rows })
  const connection = {
    id: 'r_fake',
    connectionId: 'fake',
    connectionName: 'Fake',
    name: 'herdr',
    runtime: 'herdr',
    transport: 'local',
  } as const
  const terminal = new LiveTerminal({
    connection,
    terminalId: 'cvt_111111111111',
    nativeTabId: 'window',
    handle: { cleanup: async () => {} } as never,
    proc,
    size: { cols, rows },
    reads: new CompletionReads(new Store(':memory:')),
    onClose() {},
    onReadFocus: () => counts.reads++,
    // As the server's states begin: the window has no capture, and may be taken over.
    states: [
      { message: () => ({ type: 'capture', capture: null }) },
      ...(inputLocked
        ? [{ message: () => ({ type: 'automation' }), locksInput: inputLocked }]
        : []),
    ],
  })
  const grid = (text: string, width = cols, height = rows) => textGrid(text, width, height)
  const metadata = (layout: string): WindowMetadata => ({
    id: 'window',
    name: 'Window',
    status: 'idle',
    layout,
    panes: [],
  })
  return {
    terminal,
    sizes,
    writes,
    counts,
    graphics(graphics: Screen['graphics']) {
      channels.screen.set({ grid: grid(''), mouse: [], graphics })
    },
    show(text: string, width?: number, height?: number, mouse: readonly MouseArea[] = []) {
      channels.screen.set({ grid: grid(text, width, height), mouse })
    },
    paint: (layout: string) => {
      channels.painted.set(metadata(layout))
    },
    copy: (data: string) => {
      channels.copies.emit(data)
    },
    ring: (paneId?: string) => {
      channels.bells.emit(paneId)
    },
    describe: (terminalTitle: string) => {
      const value: WindowMetadata = {
        ...metadata('layout'),
        panes: [{ id: 'pane', name: '1', active: true, status: 'working', terminalTitle }],
      }
      channels.metadata.set(value)
    },
  }
}
const kinds = (client: Client, from = 0) =>
  client.received
    .slice(from)
    .map((data) =>
      typeof data === 'string' ? JSON.parse(data).type : data.frame ? 'FRAME' : 'PATCH',
    )

test('a browser starts from a frame, then takes patches at the revisions the window reaches', async () => {
  const f = fakeWindow(),
    client = new Client()
  f.show('one')
  f.terminal.join(client.socket)
  assert.deepEqual(kinds(client), [
    'resume',
    'capture',
    'pane-focus',
    'FRAME',
    'presentation',
    'status',
    'focus-resize',
  ])
  assert.deepEqual([client.mirror.revision, mirrorText(client.mirror)[0]], [1, 'one'])
  await tick()
  f.show('one')
  await tick()
  assert.equal(client.mirror.revision, 1, 'an unchanged grid sends nothing')
  f.show('two')
  await tick()
  assert.deepEqual(kinds(client, 7), ['PATCH'])
  assert.deepEqual([client.mirror.revision, mirrorText(client.mirror)[0]], [3, 'two'])
  await f.terminal.close()
})

test('a redraw that changes nothing a completion frame says sends no frame again', async () => {
  const f = fakeWindow(),
    client = new Client()
  f.show('zero')
  f.paint('layout')
  f.terminal.join(client.socket)
  await tick()
  const frames = () => kinds(client).filter((kind) => kind === 'completion-frame').length
  assert.equal(frames(), 1)
  for (const text of ['one', 'two', 'three']) {
    f.show(text)
    f.paint('layout')
    await tick()
  }
  assert.equal(frames(), 1, 'the same frame, painted again, is not sent again')
  client.command({ type: 'input', data: '\x1b[<64;1;1M' })
  f.show('wheel')
  f.paint('layout')
  await tick()
  assert.equal(frames(), 1, 'nor after input')
  // A grid of another size goes as a FRAME, after which the browser holds no completion frame.
  f.show('wide', 9, 2)
  f.paint('layout')
  await tick()
  assert.deepEqual(kinds(client).slice(-2), ['FRAME', 'completion-frame'])
  f.show('four')
  f.paint('another')
  await tick()
  assert.equal(frames(), 3, 'a different one is')
  client.command({ type: 'view-visible', visible: false })
  client.command({ type: 'view-visible', visible: true })
  await tick()
  assert.equal(frames(), 4, 'a view shown again is sent the frame it forgot')
  await f.terminal.close()
})

test('a socket that cannot drain is owed only the latest grid', async () => {
  const f = fakeWindow(),
    fast = new Client(),
    slow = new Client()
  f.show('zero')
  f.terminal.join(fast.socket)
  f.terminal.join(slow.socket)
  await tick()
  slow.stalled = []
  const mark = slow.received.length
  f.show('one')
  for (const text of ['two', 'three', 'four']) {
    await tick()
    f.show(text)
    f.paint(text)
  }
  await tick()
  assert.deepEqual(kinds(slow, mark), ['PATCH'], 'nothing queues behind the message in flight')
  assert.equal(mirrorText(slow.mirror)[0], 'one')
  assert.equal(cells(fast.received).length, 5)
  slow.drain()
  await tick()
  assert.deepEqual(
    kinds(slow, mark),
    ['PATCH', 'PATCH', 'completion-frame'],
    'one patch brings it to the latest grid, then that grid may be acknowledged',
  )
  assert.equal(JSON.parse(slow.received.at(-1) as string).layout, 'four')
  assert.deepEqual(
    [slow.mirror.revision, mirrorText(slow.mirror)[0]],
    [fast.mirror.revision, 'four'],
  )
  await f.terminal.close()
})

test('browsers learn where the programs take the mouse when it changes, and on joining', async () => {
  const f = fakeWindow(),
    early = new Client(),
    late = new Client()
  f.show('zero')
  f.terminal.join(early.socket)
  await tick()
  const areas = (client: Client) =>
    messages(client)
      .filter((message) => message.type === 'mouse-areas')
      .map((message) => message.areas)
  assert.deepEqual(areas(early), [], 'nothing is sent while no program takes the mouse')
  const area = { x: 0, y: 0, width: 8, height: 2, reports: true }
  f.show('one', undefined, undefined, [area])
  f.show('two', undefined, undefined, [area])
  await tick()
  assert.deepEqual(areas(early), [[area]], 'once per change')
  f.terminal.join(late.socket)
  await tick()
  assert.deepEqual(areas(late), [[area]])
  f.show('three')
  await tick()
  assert.deepEqual(areas(early), [[area], []])
  await f.terminal.close()
})

test('a socket that cannot drain is owed only the latest metadata', async () => {
  const f = fakeWindow(),
    fast = new Client(),
    slow = new Client()
  f.describe('⠋ start')
  f.terminal.join(fast.socket)
  f.terminal.join(slow.socket)
  await tick()
  slow.stalled = []
  const titles = (client: Client) =>
    messages(client)
      .filter((message) => message.type === 'metadata')
      .map((message) => message.window.panes[0].terminalTitle)
  const before = titles(slow).length
  for (const title of ['⠙ one', '⠹ two', '⠸ three']) {
    f.describe(title)
    await tick()
  }
  assert.deepEqual(titles(slow).slice(before), ['⠙ one'], 'nothing queues behind it')
  assert.deepEqual(titles(fast).slice(-3), ['⠙ one', '⠹ two', '⠸ three'])
  slow.drain()
  await tick()
  assert.deepEqual(titles(slow).slice(before), ['⠙ one', '⠸ three'], 'then the current one')
  await f.terminal.close()
})

test('a window that redraws without pause keeps one message on the shared socket and waits behind the others', async () => {
  // The browser's one socket, which here lets nothing out until told to.
  const socket = new (class extends EventEmitter {
    readyState = 1
    queue: { channel: number; sent?: () => void }[] = []
    send(data: string | Uint8Array, sent?: () => void) {
      if (typeof data !== 'string') this.queue.push({ channel: data[0]!, sent })
    }
    /** The oldest queued cell message leaves for the network. */
    flush() {
      this.queue.shift()!.sent?.()
    }
  })()
  const busy = fakeWindow(),
    quiet = fakeWindow(),
    windows = [busy, quiet]
  busy.show('zero')
  quiet.show('zero')
  serveTerminalChannels(new TerminalSocket(socket as never), (channel) =>
    windows[channel.id]!.terminal.join(channel),
  )
  for (const channel of [0, 1])
    socket.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'open',
          channel,
          view: `view-000${channel}`,
          attempt: 1,
          terminalId: 'cvt_111111111111',
        }),
      ),
      false,
    )
  const queued = () => socket.queue.map(({ channel }) => channel)
  assert.deepEqual(queued(), [0, 1], 'each window sent its frame')
  socket.flush()
  socket.flush()
  for (let i = 0; i < 500; i++) busy.show(`busy ${i}`)
  quiet.show('typed')
  for (let i = 500; i < 1000; i++) busy.show(`busy ${i}`)
  assert.deepEqual(queued(), [0, 1], 'a thousand grids queue one message')
  socket.flush()
  assert.deepEqual(queued(), [1, 0], 'its next message goes behind the other window')
  socket.flush()
  socket.flush()
  busy.show('last')
  socket.flush()
  assert.deepEqual(queued(), [])
  await Promise.all(windows.map(({ terminal }) => terminal.close()))
})

test('a moved image sends only placement to an existing viewer and pixels to a new viewer', async () => {
  const f = fakeWindow(),
    first = new Client(),
    later = new Client()
  const image = { id: '1', width: 1, height: 1, pixels: '/wAA/w==' }
  const placement = {
    imageId: '1',
    imageNumber: 1,
    layer: 'above_text' as const,
    x: 0,
    y: 0,
    z: 0,
    pixelWidth: 8,
    pixelHeight: 16,
    xOffset: 0,
    yOffset: 0,
    sourceX: 0,
    sourceY: 0,
    sourceWidth: 1,
    sourceHeight: 1,
  }
  const sceneOf = (view: Client) =>
    messages(view)
      .filter((m) => m.type === 'graphics')
      .at(-1)?.graphics
  f.graphics({ images: [image], placements: [placement] })
  f.terminal.join(first.socket)
  await tick()
  assert.deepEqual(sceneOf(first).images, [image])
  const moved = { ...placement, x: 3 }
  f.graphics({ images: [image], placements: [moved] })
  f.terminal.join(later.socket)
  await tick()
  assert.deepEqual(sceneOf(first), { images: [], placements: [moved] })
  assert.deepEqual(sceneOf(later), { images: [image], placements: [moved] })
  first.stalled = []
  const before = first.received.length
  for (let n = 1; n <= 100; n++) {
    const id = String(n + 1)
    f.graphics({ images: [{ ...image, id }], placements: [{ ...placement, imageId: id }] })
  }
  assert.equal(first.received.length - before, 1, 'only the first animation frame is in flight')
  first.drain()
  await tick()
  assert.equal(first.received.length - before, 2)
  assert.equal(sceneOf(first).images[0].id, '101', 'draining jumps to the latest pixels')
  f.graphics(undefined)
  await tick()
  assert.equal(sceneOf(first), undefined)
  await f.terminal.close()
})

test('hidden and covered browsers get no cells and resume from a frame', async () => {
  const f = fakeWindow(),
    owner = new Client(),
    peer = new Client()
  f.show('first')
  f.terminal.join(owner.socket)
  f.terminal.join(peer.socket)
  peer.command({ type: 'view-visible', visible: false })
  await tick()
  let mark = peer.received.length
  f.show('second')
  f.copy('Y29weQ==')
  await tick()
  assert.deepEqual(kinds(peer, mark), [], 'a hidden browser gets no cells or clipboard')
  assert.deepEqual(kinds(owner).slice(-2), ['PATCH', 'clipboard'])
  assert.deepEqual(JSON.parse(owner.received.at(-1) as string), {
    type: 'clipboard',
    data: 'Y29weQ==',
  })
  f.paint('layout')
  peer.command({ type: 'view-visible', visible: true })
  assert.deepEqual(kinds(peer, mark), ['pane-focus', 'FRAME', 'completion-frame', 'presentation'])
  assert.equal(mirrorText(peer.mirror)[0], 'second')

  mark = peer.received.length
  owner.command({ type: 'focus-resize-begin', token: 'lease', cols: 8, rows: 2 })
  f.show('third')
  await tick()
  assert.deepEqual(cells(peer.received.slice(mark)), [], 'a covered browser gets no cells')
  assert.equal(mirrorText(owner.mirror)[0], 'third')
  owner.command({ type: 'focus-resize-end', token: 'lease' })
  await tick()
  assert.deepEqual(
    kinds(peer, mark).filter((kind) => ['FRAME', 'PATCH', 'presentation'].includes(kind)),
    ['presentation', 'FRAME', 'presentation'],
    'a released view shows the current grid before it is presented again',
  )
  assert.equal(mirrorText(peer.mirror)[0], 'third')
  await f.terminal.close()
})

test('a new size drops the old grid and every browser waits for a frame of the new one', async () => {
  const f = fakeWindow(),
    client = new Client(),
    late = new Client()
  f.show('old')
  f.terminal.join(client.socket)
  await tick()
  f.terminal.setNormalSize({ cols: 10, rows: 3 })
  assert.deepEqual(f.sizes, [{ cols: 10, rows: 3 }])
  f.terminal.join(late.socket)
  assert.deepEqual(cells(late.received), [])
  assert.deepEqual(kinds(late), ['resume', 'capture', 'pane-focus', 'status', 'focus-resize'])
  f.show('new', 10, 3)
  await tick()
  for (const viewer of [client, late]) {
    assert.deepEqual(cells(viewer.received).at(-1), {
      frame: true,
      cols: 10,
      rows: 3,
      text: 'new\n\n',
    })
    assert(!kinds(viewer).some((kind) => kind === 'resize' || kind === 'reset'))
  }
  assert.deepEqual(kinds(late).slice(-2), ['FRAME', 'presentation'])
  await f.terminal.close()
})

test('a bell rings once, only in the browser at the keyboard, and not where an agent reports its state', async () => {
  const f = fakeWindow(),
    owner = new Client(),
    peer = new Client()
  f.show('x')
  f.terminal.join(owner.socket)
  f.terminal.join(peer.socket)
  owner.command({ type: 'focus' })
  await tick()
  let mark = [owner.received.length, peer.received.length]
  f.ring('pane')
  f.ring('pane')
  f.ring()
  await tick()
  assert.deepEqual(kinds(owner, mark[0]), ['bell'], 'bells written together ring once')
  assert.deepEqual(kinds(peer, mark[1]), [], 'only the browser at the keyboard rings')
  // The pane now reports its state, as an agent does.
  f.describe('agent')
  await tick()
  mark = [owner.received.length]
  f.ring('pane')
  f.ring()
  await tick()
  assert.deepEqual(
    kinds(owner, mark[0]).filter((kind) => kind === 'bell'),
    [],
    'an agent pane, or a bell herdr names no pane for in a window with one, stays quiet',
  )
  await f.terminal.close()
})

test('a liveness probe is answered without taking input control', async () => {
  const f = fakeWindow(),
    controller = new Client(),
    passive = new Client()
  f.terminal.join(controller.socket)
  f.terminal.join(passive.socket)
  passive.command({ type: 'view-visible', visible: false })
  for (const id of ['', 'has space', 'x'.repeat(65), 'probe-1'])
    passive.command({ type: 'ping', id })
  assert.deepEqual(
    messages(passive).filter((message) => message.type === 'pong'),
    [{ type: 'pong', id: 'probe-1' }],
  )
  assert.equal(f.terminal.controller, controller.socket)
  assert.equal(f.terminal.recipient(), undefined)
  assert.deepEqual(f.writes, [])
  await f.terminal.close()
})

test('a browser reads the window once each time its read focus starts', async () => {
  const f = fakeWindow(),
    client = new Client()
  f.terminal.join(client.socket)
  const report = (focused?: unknown) =>
    client.command({ type: 'view-visible', visible: true, focused })
  report()
  report('true')
  assert.equal(f.counts.reads, 0, 'visibility alone or a malformed report is not a read')
  report(true)
  report(true)
  assert.equal(f.counts.reads, 1)
  report(false)
  report(true)
  assert.equal(f.counts.reads, 2)
  await f.terminal.close()
})

test('files go only to the browser a person last used, never to one that inherits control', async () => {
  const f = fakeWindow(),
    first = new Client(),
    second = new Client()
  f.terminal.join(first.socket)
  f.terminal.join(second.socket)
  const recipient = () => f.terminal.recipient()
  assert.equal(recipient(), undefined)
  second.command({ type: 'focus' })
  assert.equal(recipient(), second.socket)
  first.command({ type: 'focus' })
  assert.equal(recipient(), first.socket)
  first.close()
  assert.equal(f.terminal.controller, second.socket)
  assert.equal(recipient(), undefined, 'control passes on, files do not')
  second.command({ type: 'focus' })
  const maximized = new Client()
  f.terminal.join(maximized.socket)
  maximized.command({ type: 'focus-resize-begin', token: 'lease', cols: 30, rows: 9 })
  second.command({ type: 'focus' })
  assert.equal(recipient(), maximized.socket, 'a paused browser cannot take them')
  maximized.close()
  assert.equal(recipient(), undefined)
  await f.terminal.close()
})

test('a takeover of a maximized window ignores what the former owner still sends', async () => {
  const f = fakeWindow(),
    first = new Client(),
    second = new Client()
  f.show('screen')
  f.terminal.join(first.socket)
  f.terminal.join(second.socket)
  const begin = (client: Client, token: string, cols: number) =>
    client.command({ type: 'focus-resize-begin', token, cols, rows: 9 })
  begin(first, 'first', 30)
  second.command({ type: 'input', data: 'paused' })
  begin(second, 'second', 40)
  assert.equal(presentation(first)?.owned, false)
  first.command({ type: 'focus-resize-update', token: 'first', cols: 20, rows: 5 })
  first.command({ type: 'focus-resize-end', token: 'first' })
  first.command({ type: 'input', data: 'late' })
  assert.deepEqual(f.sizes.at(-1), { cols: 40, rows: 9 })
  assert.deepEqual(f.writes, [])
  second.close()
  assert.deepEqual(f.sizes.at(-1), { cols: 8, rows: 2 }, 'a lost owner gives the size back')
  await f.terminal.close()
})

test('a peer cancels only the maximization it saw, without taking control', async () => {
  const f = fakeWindow(),
    owner = new Client(),
    peer = new Client()
  f.show('screen')
  f.terminal.join(owner.socket)
  f.terminal.join(peer.socket)
  const begin = (token: string, cols: number) =>
    owner.command({ type: 'focus-resize-begin', token, cols, rows: 9 })
  const cancel = (seen: { token: string; lease: number }) =>
    peer.command({ type: 'presentation-cancel', token: seen.token, lease: seen.lease })
  begin('same', 30)
  const stale = presentation(peer)
  begin('same', 40)
  const current = presentation(peer)
  cancel(stale)
  assert.equal(presentation(peer).lease, current.lease, 'the lease, not the token, names it')
  assert.deepEqual(f.sizes.at(-1), { cols: 40, rows: 9 })
  // The owner maximizes again while the cancelled size is still being given back.
  cancel(current)
  begin('next', 50)
  cancel(current)
  assert.equal(presentation(peer).token, 'next')
  assert.deepEqual(f.sizes.at(-1), { cols: 50, rows: 9 })
  cancel(presentation(peer))
  assert.deepEqual(f.sizes.at(-1), { cols: 8, rows: 2 })
  assert.equal(f.terminal.controller, owner.socket)
  await f.terminal.close()
})

test('a window that cannot be resized closes every browser on it', async () => {
  const f = fakeWindow(),
    owner = new Client(),
    peer = new Client()
  f.terminal.join(owner.socket)
  f.terminal.join(peer.socket)
  f.terminal.proc.resize = () => {
    throw new Error('fixture resize failure')
  }
  owner.command({ type: 'focus-resize-begin', token: 'lease', cols: 30, rows: 9 })
  await f.terminal.closing
  for (const client of [owner, peer]) {
    assert.equal(client.readyState, 3)
    assert.equal(messages(client).at(-1)?.status, 'closed')
  }
})

test('keys typed during a paced paste follow it, and text after a file waits for quiet output', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fakeWindow(),
    client = new Client()
  f.terminal.join(client.socket)
  const pasting = f.terminal.captureFilePaste(client.socket)!([
    { text: 'one.png', file: true },
    { text: ' after', file: false },
  ])
  client.command({ type: 'input', data: 'typed\r' })
  f.show('[file]')
  t.mock.timers.tick(SETTLE_QUIET_MS - 1)
  await tick()
  assert.deepEqual(f.writes, ['\x1b[200~one.png\x1b[201~'])
  t.mock.timers.tick(1)
  await pasting
  await tick()
  assert.deepEqual(f.writes.slice(1), ['\x1b[200~ after\x1b[201~', 'typed\r'])
  await f.terminal.close()
})

/** A later channel of the same view. */
function successor(of: Client, maximized = false) {
  const next = new Client()
  next.view = of.view
  next.attempt = of.attempt + 1
  next.maximized = maximized
  return next
}

test('a later channel of a view replaces the one before, which can do nothing more', async () => {
  const f = fakeWindow(),
    written: string[] = []
  f.terminal.proc.write = (data) => void written.push(String(data))
  f.show('screen')
  const old = new Client(),
    peer = new Client()
  f.terminal.join(old.socket)
  f.terminal.join(peer.socket)
  assert.deepEqual(messages(old)[0], { type: 'resume', taken: null }, 'a view nobody knows')
  old.taken = 7
  const next = successor(old)
  f.terminal.join(next.socket)
  assert.deepEqual(messages(next)[0], { type: 'resume', taken: 7 }, 'it is the first message')
  assert.equal(next.taken, 7)
  assert.equal(old.readyState, 3)
  assert.equal(f.terminal.controller, next.socket, 'input control goes with the view')
  old.command({ type: 'focus' })
  old.command({ type: 'input', data: 'late' })
  next.command({ type: 'input', data: 'now' })
  assert.deepEqual(written, ['now'])
  assert.deepEqual([...f.terminal.clients.keys()], [peer.socket, next.socket])
  await f.terminal.close()
})

test('an open that arrives after the channel that replaced it changes nothing', async () => {
  const f = fakeWindow()
  f.show('screen')
  const late = new Client(),
    current = successor(late)
  f.terminal.join(current.socket)
  f.terminal.join(late.socket)
  assert.equal(late.readyState, 3)
  assert.deepEqual(late.received, [])
  assert.equal(current.readyState, 1)
  assert.equal(f.terminal.controller, current.socket)
  await f.terminal.close()
})

test('a view that lost its channel is still known, and one that shares the window is not it', async () => {
  const f = fakeWindow()
  f.show('screen')
  const old = new Client()
  f.terminal.join(old.socket)
  old.taken = 3
  old.close()
  const next = successor(old),
    other = new Client()
  f.terminal.join(next.socket)
  f.terminal.join(other.socket)
  assert.deepEqual(messages(next)[0], { type: 'resume', taken: 3 })
  assert.deepEqual(messages(other)[0], { type: 'resume', taken: null })
  await f.terminal.close()
})

test('a maximized view keeps the window at its size over a new channel, without a resize', async () => {
  const f = fakeWindow()
  f.show('screen')
  const old = new Client(),
    peer = new Client()
  f.terminal.join(old.socket)
  f.terminal.join(peer.socket)
  old.command({ type: 'focus-resize-begin', token: 'first', cols: 30, rows: 9 })
  const next = successor(old, true)
  f.terminal.join(next.socket)
  assert.deepEqual(f.sizes, [{ cols: 30, rows: 9 }], 'neither released nor taken again')
  // Presentation follows the frame of the size in force.
  f.show('screen', 30, 9)
  assert.equal(presentation(next)?.owned, true)
  assert.equal(presentation(peer)?.maximized, true)
  // The browser asks again under a token of its own.
  next.command({ type: 'focus-resize-begin', token: 'second', cols: 30, rows: 9 })
  assert.deepEqual(f.sizes, [{ cols: 30, rows: 9 }])
  next.command({ type: 'focus-resize-end', token: 'second' })
  assert.equal(f.sizes.length, 2, 'the end restores the shared size')
  assert.notDeepEqual(f.sizes[1], { cols: 30, rows: 9 })
  await f.terminal.close()
})

test('over a new channel, a maximized view asking under a token of its own keeps its lease', async () => {
  const f = fakeWindow()
  f.show('screen')
  const old = new Client(),
    peer = new Client()
  f.terminal.join(old.socket)
  f.terminal.join(peer.socket)
  old.command({ type: 'focus-resize-begin', token: 'first', cols: 30, rows: 9 })
  f.show('screen', 30, 9)
  const seen = presentation(peer)!
  const next = successor(old, true)
  f.terminal.join(next.socket)
  next.command({ type: 'focus-resize-begin', token: 'second', cols: 30, rows: 9 })
  assert.equal(presentation(next)?.token, 'second')
  assert.equal(presentation(next)?.lease, seen.lease, 'not taken again')
  assert.equal(presentation(peer)?.lease, seen.lease, 'peers are told of nothing new')
  // A peer that cancels what it saw, under the token it saw, still ends it.
  peer.command({ type: 'presentation-cancel', token: seen.token, lease: seen.lease })
  assert.equal(f.sizes.length, 2, 'the cancel restores the shared size')
  await f.terminal.close()
})

test('a view no longer maximized gives the size back when its new channel joins', async () => {
  const f = fakeWindow()
  f.show('screen')
  const old = new Client()
  f.terminal.join(old.socket)
  old.command({ type: 'focus-resize-begin', token: 'first', cols: 30, rows: 9 })
  const next = successor(old, false)
  f.terminal.join(next.socket)
  assert.equal(f.sizes.length, 2)
  await sleep(5)
  const shared = f.sizes[1]!
  f.show('screen', shared.cols, shared.rows)
  assert.equal(presentation(next)?.maximized, false)
  await f.terminal.close()
})

test('a takeover makes the window read-only for every browser, keys, pastes and drafts alike', async () => {
  let locked = false
  const f = fakeWindow(8, 2, () => locked),
    client = new Client()
  f.show('one')
  f.terminal.join(client.socket)
  const readOnly = () =>
    messages(client)
      .filter((item) => item.type === 'status')
      .at(-1)?.readOnly
  client.command({ type: 'input', data: 'a' })
  assert.equal(readOnly(), false)
  const paste = f.terminal.captureFilePaste(client.socket)!
  locked = true
  f.terminal.publishState({ type: 'automation' })
  assert.equal(readOnly(), true, 'every viewer is told at once')
  client.command({ type: 'input', data: 'b' })
  client.command({ type: 'focus' })
  client.command({ type: 'input', data: 'c' })
  assert.throws(() => f.terminal.captureFilePaste(client.socket), /takenOver/u)
  await assert.rejects(
    paste([{ text: 'pasted', file: false }]),
    /takenOver/u,
    'a paste begun before it waits',
  )
  locked = false
  f.terminal.publishState({ type: 'automation' })
  assert.equal(readOnly(), false)
  client.command({ type: 'input', data: 'd' })
  // Keys held behind a paste are checked when they are typed, not when they came.
  const second = f.terminal.captureFilePaste(client.socket)!
  const pasting = second([
    { text: 'one', file: true },
    { text: 'two', file: false },
  ])
  client.command({ type: 'input', data: 'e' })
  locked = true
  f.show('typed')
  await assert.rejects(pasting, /takenOver/u)
  await tick()
  locked = false
  assert.deepEqual(f.writes, ['a', 'd', '\x1b[200~one\x1b[201~'])
  await f.terminal.close()
})

test('a takeover refuses a person’s pane actions on the window, as it does their input', async () => {
  const store = new Store(':memory:')
  const manager = new TerminalManager({
    store,
    reads: new CompletionReads(store),
    normalSize: () => ({ cols: 80, rows: 24 }),
  })
  const act = () =>
    manager.paneAction(
      'cvt_111111111111',
      { id: 'pane', name: '' } as never,
      { action: 'zoom' } as never,
      () => true,
    )
  let locked = true
  manager.windowState({
    message: () => ({ type: 'automation' }),
    locksInput: (terminalId) => locked && terminalId === 'cvt_111111111111',
  })
  await assert.rejects(act(), /takenOver/u)
  locked = false
  await assert.rejects(act(), /Open this window first/u)
  await manager.closeAll()
  store.close()
})

test('a socket that cannot drain is owed only the latest clipboard copy', async () => {
  const f = fakeWindow(),
    fast = new Client(),
    slow = new Client()
  f.show('zero')
  f.terminal.join(fast.socket)
  f.terminal.join(slow.socket)
  await tick()
  const copies = (client: Client) =>
    messages(client)
      .filter((message) => message.type === 'clipboard')
      .map((message) => message.data)
  slow.stalled = []
  f.copy('b25l')
  f.copy('dHdv')
  f.copy('dGhyZWU=')
  await tick()
  assert.deepEqual(copies(fast), ['b25l', 'dGhyZWU='])
  assert.deepEqual(copies(slow), ['b25l'], 'one copy is in flight, the rest wait as the latest')
  slow.drain()
  await tick()
  assert.deepEqual(copies(slow), ['b25l', 'dGhyZWU='])
  await f.terminal.close()
})

test('a failed completion fence clears pendingFence so subsequent completion frames still publish', async () => {
  const { channels, proc } = fakeTransport()
  let failFence = true
  proc.completionFence = async () => {
    if (failFence) throw new Error('fence failed')
    return {
      id: 'window',
      name: 'Window',
      status: 'done',
      layout: 'after',
      panes: [
        {
          id: 'pane',
          name: '1',
          active: true,
          status: 'done',
          completion: { bootId: 'b', sequence: 1 },
        },
      ],
    }
  }
  const terminal = new LiveTerminal({
    connection: {
      id: 'r_fake',
      connectionId: 'fake',
      connectionName: 'Fake',
      name: 'herdr',
      runtime: 'herdr',
      transport: 'local',
    },
    terminalId: 'cvt_111111111111',
    nativeTabId: 'window',
    handle: { cleanup: async () => {} } as never,
    proc,
    size: { cols: 8, rows: 2 },
    reads: new CompletionReads(new Store(':memory:')),
    onClose() {},
  })
  const client = new Client()
  channels.screen.set({ grid: textGrid('ready', 8, 2), mouse: [] })
  terminal.join(client.socket)
  client.command({ type: 'completion-fence', generation: 1 })
  await tick()
  failFence = false
  channels.painted.set({
    id: 'window',
    name: 'Window',
    status: 'done',
    layout: 'after',
    panes: [
      {
        id: 'pane',
        name: '1',
        active: true,
        status: 'done',
        completion: { bootId: 'b', sequence: 1 },
      },
    ],
  })
  await tick()
  assert.ok(
    messages(client).some((m) => m.type === 'completion-frame' && m.generation === 1),
    'completion frame published after failed fence cleared pendingFence',
  )
  await terminal.close()
})

test('holding an already-closed LiveTerminal notifies closed(false) immediately', async () => {
  const f = fakeWindow()
  await f.terminal.close()
  const calls: boolean[] = []
  const hold = f.terminal.hold((removed) => calls.push(removed))
  assert.deepEqual(calls, [false])
  hold[Symbol.dispose]()
})
