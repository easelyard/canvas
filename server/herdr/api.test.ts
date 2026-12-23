import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type Socket } from 'node:net'
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  herdrApiRequest,
  herdrSocketPaths,
  localHerdrSockets,
  parseHerdrSockets,
  validateHerdrLocation,
} from './api.ts'
import { terminalIdentity } from '../../cli/terminal.ts'
import { createApp } from '../app.ts'
import { releaseConnection } from '../lifecycle.ts'
import {
  closeSpace,
  closeWindow,
  createSpace,
  createWindow,
  openTerminal,
  renameSpace,
  renameWindow,
  snapshot as readRuntime,
} from '../runtimes.ts'
import type { Connection } from '../model.ts'
import { Store } from '../state.ts'
import type { TerminalManager } from '../terminals.ts'
import { stubMachines } from '../test-machines.ts'
import { testRuntimeConnection } from '../test-runtime.ts'
import { dial } from '../test-dial.ts'

interface ApiRequest {
  id: string
  method: string
  params: Record<string, unknown>
}

async function temporary(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'cv-herdr-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

/** Listens at `path` and answers one newline-delimited request per connection, as herdr does. */
async function serve(
  t: TestContext,
  path: string,
  answer?: (request: ApiRequest, socket: Socket) => void,
) {
  const clients = new Set<Socket>()
  const server = createServer((socket) => {
    clients.add(socket)
    socket.on('error', () => {})
    let input = ''
    socket.on('data', (chunk) => {
      input += chunk.toString()
      if (input.includes('\n')) answer?.(JSON.parse(input.split('\n')[0]!), socket)
    })
  })
  await once(server.listen(path), 'listening')
  const close = async () => {
    if (!server.listening) return
    for (const client of clients) client.destroy()
    await once(server.close(), 'close')
  }
  t.after(close)
  return close
}

/** A herdr runtime on this host whose API answers with `reply`; its requests are recorded. */
async function herdrRuntime(
  t: TestContext,
  id: string,
  reply: (request: ApiRequest) => { result: unknown } | { error: unknown },
) {
  const directory = join(await temporary(t), "quoted ' session")
  await mkdir(directory)
  const paths = herdrSocketPaths({ herdrSocket: join(directory, 'herdr.sock') })
  const requests: Array<Omit<ApiRequest, 'id'>> = []
  await serve(t, paths.api, (request, socket) => {
    requests.push({ method: request.method, params: request.params })
    socket.end(JSON.stringify({ id: request.id, ...reply(request) }) + '\n')
  })
  await serve(t, paths.client)
  const connection: Connection = { id, name: 'Native', transport: 'local' }
  useMachines(t, id)
  return {
    connection,
    runtime: testRuntimeConnection(connection, { herdrSocket: paths.api }),
    requests,
  }
}

function useMachines(t: TestContext, connectionId: string) {
  const machines = stubMachines()
  t.after(() => {
    releaseConnection(connectionId)
    machines.close()
  })
}

const herdrSnapshot = () => ({
  version: '0.9.5-preview.fixture' as unknown,
  protocol: 999,
  workspaces: [{ workspace_id: 'w1', label: 'Workspace' }],
  tabs: [
    { workspace_id: 'w1', tab_id: 'w1:t1', label: 'Window', agent_status: 'idle' },
    { workspace_id: 'w1', tab_id: 'w1:t2', label: 'Empty', agent_status: 'done' },
  ],
  panes: [
    { tab_id: 'w1:t1', pane_id: 'w1:p1', agent_status: 'working', focused: true },
    { tab_id: 'w1:t1', pane_id: 'w1:p2', agent_status: 'done', focused: false },
  ],
  layouts: [{ tab_id: 'w1:t1', focused_pane_id: 'w1:p1' }],
  agents: [],
})

/** Answers as a herdr server that accepts every change. */
function accept({ method, params }: ApiRequest) {
  switch (method) {
    case 'session.snapshot':
      return { result: { type: 'session_snapshot', snapshot: herdrSnapshot() } }
    case 'workspace.create':
      return {
        result: { type: 'workspace_created', tab: { workspace_id: 'w2', tab_id: 'w2:t1' } },
      }
    case 'tab.create': {
      const workspace = params.workspace_id
      return {
        result: {
          type: 'tab_created',
          tab: { workspace_id: workspace, tab_id: `${workspace}:t3` },
        },
      }
    }
    default:
      return { result: { type: 'ok' } }
  }
}

test('herdr socket paths follow release session/XDG rules with explicit overrides', () => {
  const environment = { HOME: '/fixture/user', XDG_CONFIG_HOME: '/fixture/config' }
  assert.deepEqual(herdrSocketPaths({}, environment), {
    api: '/fixture/config/herdr/herdr.sock',
    client: '/fixture/config/herdr/herdr-client.sock',
  })
  assert.equal(
    herdrSocketPaths({ herdrSession: 'work' }, environment).api,
    '/fixture/config/herdr/sessions/work/herdr.sock',
  )
  assert.equal(
    herdrSocketPaths({ herdrSession: 'default' }, { HOME: '/fixture/user' }).api,
    '/fixture/user/.config/herdr/herdr.sock',
  )
  assert.deepEqual(herdrSocketPaths({ herdrSocket: '/custom/team.sock' }, {}), {
    api: '/custom/team.sock',
    client: '/custom/team-client.sock',
  })
  assert.equal(
    herdrSocketPaths({ herdrSocket: '/custom/team.endpoint' }, {}).client,
    '/custom/team-client.sock',
  )
  for (const herdrSocket of ['relative.sock', '/tmp/a:b.sock', '/tmp/a\n.sock'])
    assert.throws(() => validateHerdrLocation({ herdrSocket }))
  for (const herdrSession of ['..', '.', '../../other', 'name with space', 'a'.repeat(65)])
    assert.throws(() => validateHerdrLocation({ herdrSession }))
  assert.doesNotThrow(() => validateHerdrLocation({ herdrSession: '_work.1' }))
  assert.throws(() => parseHerdrSockets('{"api":"relative","client":"/tmp/client.sock"}'))
})

test('Windows herdr discovery and pane commands address the same local pipes', async () => {
  const env = { APPDATA: 'C:\\Users\\Test User\\AppData\\Roaming' }
  const marker = env.APPDATA + '\\herdr\\herdr.sock'
  const paths = herdrSocketPaths({}, env, 'win32')
  assert.deepEqual(parseHerdrSockets(paths), {
    api: '\\\\.\\pipe\\' + marker,
    client: '\\\\.\\pipe\\' + env.APPDATA + '\\herdr\\herdr-client.sock',
  })
  const pane = await terminalIdentity('herdr', {
    HERDR_SOCKET_PATH: marker,
    HERDR_PANE_ID: 'w1:p1',
  })
  assert.equal(pane.nativeSocket, paths.api)
  assert.deepEqual(herdrSocketPaths({ herdrSocket: paths.api }, {}, 'win32'), paths)
  assert.equal(
    herdrSocketPaths({ herdrSession: 'work' }, { ...env, XDG_CONFIG_HOME: 'D:\\设置' }, 'win32')
      .client,
    '\\\\.\\pipe\\D:\\设置\\herdr\\sessions\\work\\herdr-client.sock',
  )
  assert.throws(() => validateHerdrLocation({ herdrSocket: '\\\\remote\\pipe\\herdr.sock' }))
})

test('direct herdr JSON API handles fragmented responses, errors, bounds and timeouts', async (t) => {
  const socketPath = join(await temporary(t), 'api.sock')
  await serve(t, socketPath, ({ id, method, params }, socket) => {
    const response = JSON.stringify({ id, result: { marker: '中文', params } }) + '\n'
    switch (method) {
      case 'timeout':
        return
      case 'partial':
        return socket.end('{"id":')
      case 'oversize':
        return socket.end('x'.repeat(200))
      case 'error':
        return socket.end(JSON.stringify({ id, error: { message: 'fixture error' } }) + '\n')
      case 'wrong-id':
        return socket.end('{"id":"another","result":{}}\n')
      case 'escaped':
        return socket.end(response.replace('中文', '\\u4e2d\\u6587'))
    }
    // Split inside a multibyte character.
    const bytes = Buffer.from(response)
    const split = bytes.indexOf(Buffer.from('中文')) + 1
    socket.write(bytes.subarray(0, split))
    setTimeout(() => socket.end(bytes.subarray(split)), 5)
  })
  const api = () => dial(socketPath)
  assert.deepEqual(await herdrApiRequest(api, 'read', { label: "name ' ; $()" }), {
    marker: '中文',
    params: { label: "name ' ; $()" },
  })
  assert.deepEqual(await herdrApiRequest(api, 'escaped', { literal: '\\u4e3a' }), {
    marker: '中文',
    params: { literal: '\\u4e3a' },
  })
  await assert.rejects(herdrApiRequest(api, 'error'), /fixture error/u)
  await assert.rejects(herdrApiRequest(api, 'wrong-id'), /Invalid herdr API response/u)
  await assert.rejects(
    herdrApiRequest(api, 'oversize', {}, { maxResponseBytes: 100 }),
    /too large/u,
  )
  await assert.rejects(herdrApiRequest(api, 'partial'), /closed before/u)
  await assert.rejects(herdrApiRequest(api, 'timeout', {}, { timeoutMs: 40 }), /timed out/u)
})

test('local discovery follows a named session and reports a missing one', async (t) => {
  const config = join(await temporary(t), "config ' custom")
  const location = { herdrSession: '_work.1' }
  const paths = herdrSocketPaths(location, { XDG_CONFIG_HOME: config })
  await mkdir(join(config, 'herdr/sessions/_work.1'), { recursive: true })
  await serve(t, paths.api)
  await serve(t, paths.client)
  const before = process.env.XDG_CONFIG_HOME
  t.after(() => {
    if (before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before
  })
  process.env.XDG_CONFIG_HOME = config
  assert.deepEqual(await localHerdrSockets(location), paths)
  await assert.rejects(
    localHerdrSockets({ herdrSession: 'missing' }),
    /Herdr is not running: no socket at /u,
  )
})

test('a snapshot keeps native tab order, summarizes pane status and tolerates bad version metadata', async (t) => {
  const snapshot = herdrSnapshot()
  let offline = false
  const { runtime } = await herdrRuntime(t, 'native-snapshot', () =>
    offline
      ? { error: { message: 'Fixture offline' } }
      : { result: { type: 'session_snapshot', snapshot } },
  )
  const online = await readRuntime(runtime)
  assert.equal(online.status, 'online')
  assert.equal(online.serverVersion, '0.9.5-preview.fixture')
  const [window, empty] = online.spaces[0]!.terminals
  assert.deepEqual([window!.id, empty!.id], ['w1:t1', 'w1:t2'])
  assert.deepEqual(
    window!.panes.map((pane) => pane.status),
    ['working', 'done'],
  )
  assert.equal(window!.status, 'done', 'a completed pane outranks concurrent work')
  assert.equal(empty!.status, 'done', 'a tab without pane details keeps its native status')

  snapshot.panes[1]!.agent_status = 'blocked'
  assert.equal((await readRuntime(runtime)).spaces[0]!.terminals[0]!.status, 'attention')

  for (const version of [undefined, '0.9.5\x00bad', 'v'.repeat(129)]) {
    snapshot.version = version
    const { status, serverVersion } = await readRuntime(runtime)
    assert.deepEqual({ status, serverVersion }, { status: 'online', serverVersion: undefined })
  }

  snapshot.version = '0.9.6'
  offline = true
  const unavailable = await readRuntime(runtime)
  assert.equal(unavailable.status, 'offline')
  assert.equal(unavailable.serverVersion, undefined)
  offline = false
  assert.equal((await readRuntime(runtime)).serverVersion, '0.9.6')
})

test('resource changes send the native herdr requests', async (t) => {
  let malformed = false
  const { runtime, requests } = await herdrRuntime(t, 'native-changes', (request) =>
    malformed && request.method !== 'session.snapshot'
      ? { result: { type: 'ok' } }
      : accept(request),
  )
  const handle = await openTerminal(runtime, 'w1', 'w1:t1')
  await handle.cleanup()

  const label = "name ' ; $() 中文"
  assert.deepEqual(await createSpace(runtime, label), { spaceId: 'w2', windowId: 'w2:t1' })
  await renameSpace(runtime, 'w1', label)
  assert.deepEqual(await createWindow(runtime, 'w1', label), { spaceId: 'w1', windowId: 'w1:t3' })
  await renameWindow(runtime, 'w1', 'w1:t1', label)
  await closeWindow(runtime, 'w1', 'w1:t1')
  await closeSpace(runtime, 'w1')
  // Without a name herdr names the resource itself.
  await createSpace(runtime)
  await createSpace(runtime, '  ', 'w1')
  await createWindow(runtime, 'w1', '  ')
  await assert.rejects(createSpace(runtime, undefined, 'missing'), /Space no longer exists/u)
  assert.deepEqual(
    requests.filter((request) => request.method !== 'session.snapshot'),
    [
      { method: 'workspace.create', params: { label, focus: false } },
      { method: 'workspace.rename', params: { workspace_id: 'w1', label } },
      { method: 'tab.create', params: { workspace_id: 'w1', label, focus: false } },
      { method: 'tab.rename', params: { tab_id: 'w1:t1', label } },
      { method: 'tab.close', params: { tab_id: 'w1:t1' } },
      { method: 'workspace.close', params: { workspace_id: 'w1' } },
      { method: 'workspace.create', params: { focus: false } },
      { method: 'workspace.create', params: { source_workspace_id: 'w1', focus: false } },
      { method: 'tab.create', params: { workspace_id: 'w1', focus: false } },
    ],
  )

  malformed = true
  await assert.rejects(createWindow(runtime, 'w1'), /Unexpected herdr creation response/u)
})

test('the HTTP API creates herdr resources without a name, but renames only to one', async (t) => {
  const { connection, runtime, requests } = await herdrRuntime(t, 'native-http', accept)
  const store = new Store(':memory:')
  t.after(() => store.close())
  store.put('connection', connection)
  const { id } = store.put('runtime', { ...runtime, connectionId: connection.id })
  store.access.addSession('creation-fixture')
  const app = createApp(
    store,
    { username: 'fixture', passwordHash: 'unused' },
    {} as TerminalManager,
  )
  const call = (path: string, method: string, body: unknown) =>
    app.request(`http://localhost/api/${path}`, {
      method,
      headers: {
        Host: 'localhost',
        Origin: 'http://localhost',
        Authorization: 'Bearer creation-fixture',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
  const spaces = `runtimes/${id}/spaces`
  const referenceTerminalId = store.directory.register(id, 'w1', 'w1:t1', 'Test')

  for (const [path, body, window] of [
    [spaces, {}, 'w2:t1'],
    [spaces, { name: '  ', referenceTerminalId }, 'w2:t1'],
    [`${spaces}/w1/terminals`, {}, 'w1:t3'],
  ] as const) {
    const response = await call(path, 'POST', body)
    assert.equal(response.status, 201)
    assert.deepEqual(await response.json(), { terminalId: store.directory.idOf(id, window) })
    assert(!('label' in requests.at(-1)!.params))
  }
  for (const [path, method, body] of [
    [`${spaces}/w1`, 'PATCH', {}],
    [`${spaces}/w1`, 'PATCH', { name: '  ' }],
    [`terminals/${referenceTerminalId}`, 'PATCH', {}],
    [`terminals/${referenceTerminalId}`, 'PATCH', { name: '  ' }],
    [spaces, 'POST', { referenceTerminalId: 'missing' }],
    [`${spaces}/w1/terminals`, 'POST', { name: 42 }],
  ] as const)
    assert.equal((await call(path, method, body)).status, 400, `${method} ${path}`)
})

test('an endpoint that answered with an error is kept; one that cannot be reached is looked up again', async (t) => {
  const root = await temporary(t)
  // Two herdr servers, told apart by their workspace's label. Each refuses every change.
  const herdr = async (name: string) => {
    await mkdir(join(root, name))
    await serve(t, join(root, name, 'herdr-client.sock'))
    return serve(t, join(root, name, 'herdr.sock'), ({ id, method }, socket) => {
      const snapshot = { ...herdrSnapshot(), workspaces: [{ workspace_id: 'w1', label: name }] }
      const answer =
        method === 'session.snapshot'
          ? { result: { type: 'session_snapshot', snapshot } }
          : { error: { code: 'invalid', message: 'Fixture refuses' } }
      socket.end(JSON.stringify({ id, ...answer }) + '\n')
    })
  }
  const closeFirst = await herdr('first')
  await herdr('second')
  const point = async (target: string) => {
    for (const name of ['herdr.sock', 'herdr-client.sock']) {
      await rm(join(root, name), { force: true })
      await symlink(join(root, target, name), join(root, name))
    }
  }
  await point('first')
  const connection: Connection = {
    id: 'remembered-endpoint',
    name: 'Remembered',
    transport: 'local',
  }
  const runtime = testRuntimeConnection(connection, { herdrSocket: join(root, 'herdr.sock') })
  useMachines(t, connection.id)
  const label = async () => {
    const listed = await readRuntime(runtime)
    return listed.status === 'online' ? listed.spaces[0]?.name : listed.status
  }
  assert.equal(await label(), 'first')
  await point('second')
  await assert.rejects(renameWindow(runtime, 'w1', 'w1:t1', 'Renamed'), /Fixture refuses/u)
  assert.equal(await label(), 'first', 'herdr answered, so where it listens is still known')
  await closeFirst()
  assert.equal(await label(), 'offline')
  assert.equal(await label(), 'second', 'a server that could not be reached is looked up again')
})
