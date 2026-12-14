import { setTimeout as sleep } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createConnection, createServer, type Socket } from 'node:net'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApp } from './app.ts'
import {
  Store,
  noteNodeSchema,
  type Canvas,
  type Connection,
  type RuntimeConnection,
  type TerminalNode,
} from './state.ts'
import type { TerminalChannel } from './terminal-channels.ts'
import { TerminalManager, terminalKey } from './terminals.ts'
import { releaseConnection } from './lifecycle.ts'
import { setMachines, type Machines } from './machine.ts'
import { closeWindow, createSpace, createWindow, listResources } from './runtimes.ts'
import { testCanvasId, testConnectionId } from './test-ids.ts'
import { createTestRuntime } from './test-runtime.ts'
import type { MachineRequest, StreamRequest } from '../shared/connect.ts'

/**
 * The machine behind a connection: herdr's sockets as the machine would find them, and one direct
 * connection per socket stream. Native protocol traffic stays real on the fixture's own sockets.
 */
function localMachine(api: string, client: string) {
  setMachines({
    request: async (_connection: Connection, request: MachineRequest) => {
      if (request.operation === 'discover-runtime') return { api, client }
      throw new Error(`Unexpected machine request: ${request.operation}`)
    },
    stream: async (_connection: Connection, request: StreamRequest) => {
      if (request.kind !== 'socket') throw new Error(`Unexpected machine stream: ${request.kind}`)
      return createConnection(request.path)
    },
  } as unknown as Machines)
}

/** Ordered writes carry their page and sequence number. */
let writes = 0
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'canvas-close-'))
  const store = new Store(join(directory, 'canvas.db'))
  const sockets = new Set<Socket>(),
    requests: string[] = []
  const tabs = [
    { workspace_id: 'space', tab_id: 'closed', label: 'Window' },
    { workspace_id: 'space', tab_id: 'sibling', label: 'Sibling' },
    { workspace_id: 'other', tab_id: 'kept', label: 'Kept' },
  ]
  let fail = false,
    failDiscovery = false,
    lastPane = true,
    hold: Promise<void> | undefined,
    notifyStarted: (() => void) | undefined
  const native = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    let text = ''
    socket.on('data', async (chunk) => {
      text += chunk.toString()
      if (!text.includes('\n')) return
      const request = JSON.parse(text.slice(0, text.indexOf('\n')))
      text = ''
      requests.push(request.method)
      if (request.method === 'session.snapshot') {
        if (failDiscovery) {
          socket.end(
            JSON.stringify({ id: request.id, error: { message: 'Discovery unavailable' } }) + '\n',
          )
          return
        }
        socket.end(
          JSON.stringify({
            id: request.id,
            result: {
              snapshot: {
                version: 'fixture',
                workspaces: [
                  { workspace_id: 'space', label: 'Space' },
                  { workspace_id: 'other', label: 'Other' },
                ],
                tabs,
                panes: [],
                layouts: [],
                agents: [],
              },
            },
          }) + '\n',
        )
        return
      }
      notifyStarted?.()
      await hold
      if (fail) {
        socket.end(JSON.stringify({ id: request.id, error: { message: 'Close refused' } }) + '\n')
        return
      }
      if (request.method === 'tab.close') {
        const index = tabs.findIndex((tab) => tab.tab_id === request.params.tab_id)
        if (index >= 0) tabs.splice(index, 1)
      } else if (request.method === 'workspace.close') {
        for (let index = tabs.length - 1; index >= 0; index--)
          if (tabs[index]!.workspace_id === request.params.workspace_id) tabs.splice(index, 1)
      } else assert.fail(`Unexpected native operation ${request.method}`)
      socket.end(JSON.stringify({ id: request.id, result: {} }) + '\n')
    })
  })
  const client = createServer((socket) => socket.destroy())
  const apiPath = join(directory, 'herdr.sock'),
    clientPath = join(directory, 'herdr-client.sock')
  await Promise.all([
    new Promise<void>((resolve) => native.listen(apiPath, resolve)),
    new Promise<void>((resolve) => client.listen(clientPath, resolve)),
  ])
  localMachine(apiPath, clientPath)
  const connection = store.put<Connection>('connection', {
    id: testConnectionId(),
    name: 'Connection',
    transport: 'local',
  })
  const runtime = createTestRuntime(store, connection, { herdrSocket: apiPath })
  const otherSource = store.put<Connection>('connection', {
    ...connection,
    id: testConnectionId(),
    name: 'Another connection',
  })
  const otherRuntime = createTestRuntime(store, otherSource)
  const app = createApp(store, { username: 'fixture', passwordHash: 'unused' }, {
    closeAll: async () => {},
    closeConnection: async () => {},
    closeRuntime: async () => {},
    notifications: { subscribe: () => ({ [Symbol.dispose]() {} }) },
    async paneAction(
      _runtime: RuntimeConnection,
      _spaceId: string,
      windowId: string,
      _pane: unknown,
      command: { action: string },
      authorized: () => boolean,
    ) {
      if (!authorized()) throw new Error('Pane changed')
      requests.push(`pane.${command.action}`)
      notifyStarted?.()
      await hold
      if (fail) throw new Error('Close refused')
      if (command.action === 'close' && lastPane) {
        const index = tabs.findIndex((tab) => tab.tab_id === windowId)
        if (index >= 0) tabs.splice(index, 1)
      }
    },
  } as unknown as TerminalManager)
  store.addSession('fixture')
  const headers = () => ({
    Authorization: 'Bearer fixture',
    'Content-Type': 'application/json',
    'Canvas-Write': `test.${++writes}`,
  })
  const request = (path: string, method = 'GET', body?: unknown) =>
    app.request(`http://localhost${path}`, {
      method,
      headers: headers(),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const close = (window = 'closed') =>
    request(`/api/runtimes/${runtime.id}/spaces/space/windows/${window}`, 'DELETE')
  const closePane = () =>
    request(`/api/runtimes/${runtime.id}/spaces/space/windows/closed/pane-action`, 'POST', {
      pane: { bootId: 'fixture', paneId: 'pane' },
      command: { action: 'close' },
    })
  const node = (
    id: string,
    windowId: string,
    runtimeId = runtime.id,
    spaceId = 'space',
  ): TerminalNode => ({
    id,
    type: 'terminal',
    runtimeId,
    spaceId,
    windowId,
    x: 0,
    y: 0,
    width: 480,
    height: 302,
  })
  const note = noteNodeSchema.parse({
    id: randomUUID(),
    type: 'note',
    title: 'Note',
    content: 'Keep',
    color: 'yellow',
    x: 10,
    y: 20,
    width: 320,
    height: 240,
  })
  const a = store.put<Canvas>('canvas', {
    id: testCanvasId(),
    name: 'A',
    nodes: [node('a-closed', 'closed', runtime.id, 'old-space'), node('a-kept', 'kept'), note],
  })
  const b = store.put<Canvas>('canvas', {
    id: testCanvasId(),
    name: 'B',
    nodes: [node('b-closed', 'closed', runtime.id), node('b-foreign', 'closed', otherRuntime.id)],
  })
  store.setWindowSize(runtime.id, 'closed', { width: 900, height: 600 })
  store.setWindowSize(runtime.id, 'kept', { width: 700, height: 400 })
  store.setWindowSize(otherRuntime.id, 'closed', { width: 800, height: 500 })
  t.after(async () => {
    for (const socket of sockets) socket.destroy()
    await Promise.all([
      new Promise<void>((resolve) => native.close(() => resolve())),
      new Promise<void>((resolve) => client.close(() => resolve())),
    ])
    store.close()
    await rm(directory, { recursive: true, force: true })
  })
  return {
    store,
    connection,
    runtime,
    otherSource,
    otherRuntime,
    app,
    a,
    b,
    node,
    requests,
    tabs,
    request,
    close,
    closePane,
    keepOtherPane() {
      lastPane = false
    },
    reject() {
      fail = true
    },
    rejectDiscovery() {
      failDiscovery = true
    },
    hold() {
      const { promise, resolve: release } = Promise.withResolvers<void>()
      hold = promise
      const waiting = Promise.withResolvers<void>()
      notifyStarted = waiting.resolve
      return { started: waiting.promise, release }
    },
    delayedLayout() {
      let release!: () => void
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          release = () => {
            controller.enqueue(
              new TextEncoder().encode(
                JSON.stringify({
                  nodes: [
                    { id: 'a-closed', x: 900, width: 2000 },
                    { id: 'a-kept', x: 25 },
                  ],
                }),
              ),
            )
            controller.close()
          }
        },
      })
      return {
        release,
        result: app.request(`http://localhost/api/canvases/${a.id}/layout`, {
          method: 'PATCH',
          headers: headers(),
          body,
          duplex: 'half',
        } as RequestInit),
      }
    },
  }
}

test('explicit native close removes every matching reference and shared size in one snapshot', async (t) => {
  const f = await fixture(t),
    revision = f.store.revision,
    snapshots: ReturnType<Store['snapshot']>[] = []
  f.store.on('change', () => snapshots.push(f.store.snapshot()))
  const layout = f.delayedLayout()
  assert.equal((await f.close()).status, 200)
  assert.equal(f.store.revision, revision + 1)
  assert.equal(snapshots.length, 1)
  const state = snapshots[0]!
  assert.deepEqual(
    state.canvases.find((canvas) => canvas.id === f.a.id)!.nodes.map((node) => node.id),
    ['a-kept', f.a.nodes[2]!.id],
  )
  assert.deepEqual(
    state.canvases.find((canvas) => canvas.id === f.b.id)!.nodes.map((node) => node.id),
    ['b-foreign'],
  )
  assert.equal(state.windowSizes[`${f.runtime.id}/closed`], undefined)
  assert.deepEqual(state.windowSizes[`${f.runtime.id}/kept`], { width: 700, height: 400 })
  assert.deepEqual(state.windowSizes[`${f.otherRuntime.id}/closed`], { width: 800, height: 500 })
  assert(!f.tabs.some((tab) => tab.tab_id === 'closed'))
  layout.release()
  assert.equal((await layout.result).status, 200)
  assert.equal(
    f.store.get<Canvas>('canvas', f.a.id)!.nodes.find((node) => node.id === 'a-kept')!.x,
    25,
  )
  assert(!f.store.get<Canvas>('canvas', f.a.id)!.nodes.some((node) => node.id === 'a-closed'))
  assert.equal(
    f.store.get('window-size', `${f.runtime.id}/closed`),
    undefined,
    'late layout must not recreate a deleted native size',
  )
})

test('failed and unauthorized native closes preserve references and sizes', async (t) => {
  const f = await fixture(t),
    before = f.store.snapshot()
  const invalidRuntime = await f.request(
    '/api/runtimes/not-a-runtime/spaces/space/windows/closed/pane-action',
    'POST',
    { pane: { bootId: 'fixture', paneId: 'pane' }, command: { action: 'close' } },
  )
  assert.equal(invalidRuntime.status, 400)
  assert.match((await invalidRuntime.json()).error, /runtimeId/u)
  const endpoint = `/api/runtimes/${f.runtime.id}/spaces/space/windows/closed`
  assert.equal(
    (await f.app.request(`http://localhost${endpoint}`, { method: 'DELETE' })).status,
    401,
  )
  assert.deepEqual(f.requests, [])
  f.reject()
  assert.equal((await f.close()).status, 400)
  assert.deepEqual(f.store.snapshot(), before)
  assert(f.tabs.some((tab) => tab.tab_id === 'closed'))
})

test('closing the last pane through Canvas removes every window reference and shared size', async (t) => {
  const f = await fixture(t),
    revision = f.store.revision
  assert.equal((await f.closePane()).status, 200)
  assert.equal(f.store.revision, revision + 1)
  assert.deepEqual(
    f.store.list<Canvas>('canvas').flatMap((canvas) => canvas.nodes.map((node) => node.id)),
    ['a-kept', f.a.nodes[2]!.id, 'b-foreign'],
  )
  assert.equal(f.store.snapshot().windowSizes[`${f.runtime.id}/closed`], undefined)
  assert.deepEqual(f.requests, ['pane.close', 'session.snapshot'])
})

test('closing one of several panes preserves its window references and size', async (t) => {
  const f = await fixture(t),
    before = f.store.snapshot()
  f.keepOtherPane()
  assert.equal((await f.closePane()).status, 200)
  assert.deepEqual(f.store.snapshot(), before)
})

test('a failed or unauthorized pane close and unavailable discovery never remove references', async (t) => {
  for (const failure of ['close', 'discovery']) {
    const f = await fixture(t),
      before = f.store.snapshot()
    assert.equal(
      (
        await f.app.request(
          `http://localhost/api/runtimes/${f.runtime.id}/spaces/space/windows/closed/pane-action`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              pane: { bootId: 'fixture', paneId: 'pane' },
              command: { action: 'close' },
            }),
          },
        )
      ).status,
      401,
    )
    assert.deepEqual(f.requests, [])
    if (failure === 'close') f.reject()
    else f.rejectDiscovery()
    assert.equal((await f.closePane()).status, failure === 'close' ? 400 : 200)
    assert.deepEqual(f.store.snapshot(), before)
  }
})

test('an endpoint edit during pane closure cannot remove replacement references', async (t) => {
  const f = await fixture(t),
    gate = f.hold(),
    pending = f.closePane()
  await gate.started
  f.store.updateRuntime({ ...f.runtime, herdrSocket: join('/replacement', 'herdr.sock') })
  const before = f.store.snapshot()
  gate.release()
  assert.equal((await pending).status, 200)
  assert.deepEqual(f.store.snapshot(), before)
})

test('external closure remains a discoverable closed placeholder without deleting references', async (t) => {
  const f = await fixture(t),
    before = f.store.snapshot()
  await closeWindow(f.runtime, 'space', 'closed')
  const resources = await listResources(f.runtime)
  assert.equal(resources.status, 'online')
  assert(resources.spaces.every((space) => space.windows.every((window) => window.id !== 'closed')))
  assert.deepEqual(f.store.snapshot(), before)
})

test('an endpoint edit during native close cannot remove references for its replacement', async (t) => {
  const f = await fixture(t),
    gate = f.hold(),
    pending = f.close()
  await gate.started
  f.store.updateRuntime({ ...f.runtime, herdrSocket: join('/replacement', 'herdr.sock') })
  const before = f.store.snapshot()
  gate.release()
  assert.equal((await pending).status, 200)
  assert.deepEqual(f.store.snapshot(), before)
  assert(
    !f.tabs.some((tab) => tab.tab_id === 'closed'),
    'the original native operation still completed',
  )
})

test('a display-name edit during native close still clears the same endpoint references', async (t) => {
  const f = await fixture(t),
    gate = f.hold(),
    pending = f.close()
  await gate.started
  f.store.put('connection', { ...f.connection, name: 'Renamed' })
  gate.release()
  assert.equal((await pending).status, 200)
  assert(
    f.store
      .list<Canvas>('canvas')
      .every((canvas) =>
        canvas.nodes.every(
          (node) =>
            node.type !== 'terminal' ||
            node.runtimeId !== f.runtime.id ||
            node.windowId !== 'closed',
        ),
      ),
  )
})

test('closing a space cleans its confirmed native windows rather than stale reference space IDs', async (t) => {
  const f = await fixture(t)
  f.store.put('canvas', {
    ...f.a,
    nodes: [...f.a.nodes, f.node('a-sibling', 'sibling', f.runtime.id, 'stale-space')],
  })
  const revision = f.store.revision
  assert.equal(
    (await f.request(`/api/runtimes/${f.runtime.id}/spaces/space`, 'DELETE')).status,
    200,
  )
  assert.equal(f.store.revision, revision + 1)
  const terminals = f.store
    .list<Canvas>('canvas')
    .flatMap((canvas) => canvas.nodes.filter((node) => node.type === 'terminal'))
  assert.deepEqual(
    terminals.map((node) => node.id),
    ['a-kept', 'b-foreign'],
  )
  assert.deepEqual(f.requests, ['session.snapshot', 'workspace.close', 'session.snapshot'])
})

test('a tab moved out during space closure retains its references and shared size', async (t) => {
  const f = await fixture(t),
    gate = f.hold()
  f.store.put('canvas', { ...f.a, nodes: [...f.a.nodes, f.node('a-sibling', 'sibling')] })
  const pending = f.request(`/api/runtimes/${f.runtime.id}/spaces/space`, 'DELETE')
  await gate.started
  f.tabs.find((tab) => tab.tab_id === 'closed')!.workspace_id = 'other'
  gate.release()
  assert.equal((await pending).status, 200)
  const ids = f.store
    .list<Canvas>('canvas')
    .flatMap((canvas) => canvas.nodes.map((node) => node.id))
  assert(ids.includes('a-closed') && ids.includes('b-closed'))
  assert(!ids.includes('a-sibling'))
  assert.deepEqual(f.store.windowSize(f.runtime.id, 'closed'), { width: 900, height: 600 })
})

test('a successful space close with unavailable follow-up discovery keeps references', async (t) => {
  const f = await fixture(t),
    before = f.store.snapshot(),
    gate = f.hold()
  const pending = f.request(`/api/runtimes/${f.runtime.id}/spaces/space`, 'DELETE')
  await gate.started
  f.rejectDiscovery()
  gate.release()
  assert.equal(
    (await pending).status,
    200,
    'verification failure does not report an already completed native close as failed',
  )
  assert.deepEqual(f.store.snapshot(), before)
  assert(!f.tabs.some((tab) => tab.workspace_id === 'space'))
})

test('reference cleanup rolls back every canvas and size when a write fails', async (t) => {
  const f = await fixture(t),
    before = f.store.snapshot()
  f.store.db.exec(
    `CREATE TRIGGER refuse_reference_cleanup BEFORE UPDATE ON documents WHEN OLD.kind='canvas' AND OLD.id='${f.b.id}' BEGIN SELECT RAISE(ABORT, 'fixture write failed'); END;`,
  )
  assert.throws(() => f.store.removeWindowReferences(f.runtime, ['closed']), /fixture write failed/)
  assert.deepEqual(f.store.snapshot(), before)
})

test('official herdr window and final-pane closes remove references while nonfinal and external closes preserve them', async (t) => {
  const binary = process.env.CANVAS_TEST_HERDR_SERVER_BINARY
  if (!binary) {
    t.skip('Set CANVAS_TEST_HERDR_SERVER_BINARY to an unmodified upstream server')
    return
  }
  const directory = await mkdtemp(join(tmpdir(), 'canvas-close-native-')),
    config = join(directory, 'config')
  await mkdir(join(config, 'herdr'), { recursive: true })
  await writeFile(
    join(config, 'herdr/config.toml'),
    'onboarding=false\n[terminal]\ndefault_shell="/bin/sh"\nshell_mode="non_login"\n',
  )
  const env = {
    PATH: process.env.PATH,
    HOME: directory,
    USER: 'fixture',
    LANG: 'C.UTF-8',
    XDG_CONFIG_HOME: config,
    XDG_STATE_HOME: join(directory, 'state'),
  }
  const native = spawn(binary, ['--session', 'close-reference', 'server'], { env, stdio: 'ignore' })
  const store = new Store(join(directory, 'canvas.db'))
  const manager = new TerminalManager()
  const connection = store.put<Connection>('connection', {
    id: testConnectionId(),
    name: 'Isolated native',
    transport: 'local',
  })
  const runtime = createTestRuntime(store, connection, {
    herdrSocket: join(config, 'herdr/sessions/close-reference/herdr.sock'),
  })
  localMachine(
    join(config, 'herdr/sessions/close-reference/herdr.sock'),
    join(config, 'herdr/sessions/close-reference/herdr-client.sock'),
  )
  t.after(async () => {
    await manager.closeAll()
    releaseConnection(connection.id)
    if (native.exitCode === null && native.signalCode === null) {
      const done = new Promise<void>((resolve) => native.once('exit', () => resolve()))
      native.kill()
      const timer = setTimeout(() => native.kill('SIGKILL'), 3000)
      await done
      clearTimeout(timer)
    }
    store.close()
    await rm(directory, { recursive: true, force: true })
  })
  const deadline = Date.now() + 10000
  while ((await listResources(runtime)).status !== 'online') {
    assert(
      Date.now() < deadline && native.exitCode === null,
      'isolated native server did not become ready',
    )
    await sleep(25)
  }
  const space = await createSpace(runtime, 'Close fixture'),
    other = await createWindow(runtime, space.spaceId, 'Keep')
  const node = (id: string, windowId: string): TerminalNode => ({
    id,
    runtimeId: runtime.id,
    spaceId: space.spaceId,
    windowId,
    type: 'terminal',
    x: 0,
    y: 0,
    width: 480,
    height: 302,
  })
  store.put<Canvas>('canvas', {
    id: testCanvasId(),
    name: 'One',
    nodes: [node('one', space.windowId), node('kept', other.windowId)],
  })
  store.put<Canvas>('canvas', {
    id: testCanvasId(),
    name: 'Two',
    nodes: [node('two', space.windowId)],
  })
  const app = createApp(store, { username: 'fixture', passwordHash: 'unused' }, manager)
  store.addSession('fixture')
  const close = await app.request(
    `http://localhost/api/runtimes/${runtime.id}/spaces/${space.spaceId}/windows/${space.windowId}`,
    {
      method: 'DELETE',
      headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
    },
  )
  assert.equal(close.status, 200)
  assert.deepEqual(
    store.list<Canvas>('canvas').map((canvas) => canvas.nodes.map((node) => node.id)),
    [['kept'], []],
  )
  const snapshot = await listResources(runtime)
  assert(
    snapshot.spaces.some((space) => space.windows.some((window) => window.id === other.windowId)),
  )
  assert(
    snapshot.spaces.every((group) => group.windows.every((window) => window.id !== space.windowId)),
  )

  const external = await createWindow(runtime, space.spaceId, 'External close')
  const secondCanvas = store.list<Canvas>('canvas').find((canvas) => canvas.name === 'Two')!
  store.put('canvas', {
    ...secondCanvas,
    nodes: [node('also-kept', other.windowId), node('external', external.windowId)],
  })
  store.setWindowSize(runtime.id, other.windowId, { width: 900, height: 600 })
  const beforeExternal = store.snapshot()
  await closeWindow(runtime, space.spaceId, external.windowId)
  assert.deepEqual(
    store.snapshot(),
    beforeExternal,
    'external closure preserves the neutral Closed placeholder',
  )

  const client = new EventEmitter() as EventEmitter & {
    readyState: number
    bufferedAmount: number
    send(data: unknown): void
    close(): void
  }
  client.readyState = 1
  Object.assign(client, { view: 'view-close', attempt: 1, maximized: false, taken: 0 })
  client.bufferedAmount = 0
  client.send = () => {}
  client.close = () => {
    client.readyState = 3
    client.emit('close')
  }
  await manager.connect(
    runtime,
    { runtimeId: runtime.id, spaceId: space.spaceId, windowId: other.windowId },
    client as unknown as TerminalChannel,
  )
  const terminal = (await manager.entries.get(terminalKey(runtime.id, other.windowId)))!
  const metadata = terminal.proc.completionSnapshot()!
  const pane = {
    bootId: metadata.state.bootId,
    paneId: metadata.windows.find((window) => window.id === other.windowId)!.panes[0]!.id,
  }
  const action = (command: { action: string }) =>
    app.request(
      `http://localhost/api/runtimes/${runtime.id}/spaces/${space.spaceId}/windows/${other.windowId}/pane-action`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
        body: JSON.stringify({ pane, command }),
      },
    )
  assert.equal((await action({ action: 'split-right' })).status, 200)
  const beforePaneClose = store.snapshot()
  const closeOne = await action({ action: 'close' })
  assert.equal(closeOne.status, 200, await closeOne.text())
  assert.deepEqual(store.snapshot(), beforePaneClose, 'closing a nonfinal pane keeps the window')
  const remaining = (await listResources(runtime)).spaces
    .flatMap((space) => space.windows)
    .find((window) => window.id === other.windowId)!
  pane.paneId = remaining.panes![0]!.id
  const lastPaneClose = await action({ action: 'close' })
  assert.equal(lastPaneClose.status, 200, await lastPaneClose.text())
  assert(
    store
      .list<Canvas>('canvas')
      .every(
        (canvas) =>
          !canvas.nodes.some(
            (node) => node.type === 'terminal' && node.windowId === other.windowId,
          ),
      ),
    'closing the last pane removes its window references',
  )
  assert.equal(store.snapshot().windowSizes[`${runtime.id}/${other.windowId}`], undefined)
  assert(
    store
      .list<Canvas>('canvas')
      .some((canvas) => canvas.nodes.some((node) => node.id === 'external')),
    'explicit close never prunes an externally closed sibling',
  )
})
