import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from './app.ts'
import { Store, connectionKey, type Connection, type Runtime } from './state.ts'
import { hashPassword } from './auth.ts'
import type { TerminalManager } from './terminals.ts'
import { buildInfo } from './build-info.ts'

test('authentication, CSRF rejection and persistent canvas CRUD', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-unit-'))
  const store = new Store(join(dir, 'state.db'))
  let closed = 0
  const app = createApp(
    store,
    { username: 'test', passwordHash: hashPassword('fixture-password') },
    {
      closeAll: async () => {
        closed++
      },
      closeConnection: async (_id: string, afterClose?: () => Promise<void>) => {
        await afterClose?.()
      },
    } as unknown as TerminalManager,
  )
  const call = (
    path: string,
    method = 'GET',
    body?: unknown,
    token?: string,
    origin = 'http://localhost',
  ) =>
    app.request(`http://localhost${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Host: 'localhost',
        Origin: origin,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  try {
    const probe = await call('/api/session')
    assert.equal(probe.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await probe.json(), {
      authenticated: false,
      username: 'test',
      server: buildInfo,
    })
    assert.equal((await call('/api/state')).status, 401)
    assert.equal(
      (await app.request('http://localhost/')).status,
      404,
      'only the API requires a session',
    )
    assert.equal(
      (
        await call('/api/login', 'POST', {
          username: 'test',
          password: 'wrong',
        })
      ).status,
      401,
    )
    assert.equal(
      (
        await call(
          '/api/login',
          'POST',
          { username: 'test', password: 'fixture-password' },
          undefined,
          'https://evil.example',
        )
      ).status,
      403,
    )
    const login = await call('/api/login', 'POST', {
      username: 'test',
      password: 'fixture-password',
    })
    assert.equal(login.status, 200)
    const { token, expiresAt, server } = await login.json()
    assert.deepEqual(server, buildInfo)
    assert.match(token, /^[A-Za-z0-9_-]{43}$/u)
    assert(expiresAt > Date.now() + 6 * 86400_000)
    assert.equal(login.headers.get('set-cookie'), null)
    assert.equal(
      (
        await app.request('http://localhost/api/state', {
          headers: { Cookie: `canvas_session=${token}` },
        })
      ).status,
      401,
    )
    assert.deepEqual(await (await call('/api/session', 'GET', undefined, token)).json(), {
      authenticated: true,
      username: 'test',
      server: buildInfo,
    })
    const created = await call('/api/canvases', 'POST', { name: 'Investigation', nodes: [] }, token)
    assert.equal(created.status, 201)
    const canvas = (await created.json()) as { id: string }
    assert.equal(
      (await call(`/api/canvases/${canvas.id}`, 'PATCH', { name: 'Renamed' }, token)).status,
      200,
    )
    assert.equal(store.list<{ name: string }>('canvas')[0]!.name, 'Renamed')
    assert.equal(
      (await call(`/api/canvases/${canvas.id}`, 'PATCH', { nodes: [] }, token)).status,
      400,
      'cards change through their own routes',
    )
    assert.equal(
      (
        await call(
          '/api/connections',
          'POST',
          {
            name: 'Bad',
            transport: 'ssh',
            target: '-oProxyCommand=evil',
          },
          token,
        )
      ).status,
      400,
    )
    assert.equal((await call('/api/logout', 'POST', {}, token)).status, 200)
    assert.equal(closed, 0, "logout must preserve other sessions' terminals")
    assert.equal((await call('/api/state', 'GET', undefined, token)).status, 401)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('empty herdr settings explicitly clear overrides while omitted PATCH fields remain unchanged', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-connection-clear-'))
  const store = new Store(join(dir, 'state.db'))
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  store.addSession('connection-clear')
  const closedConnections: string[] = []
  const closedRuntimes: string[] = []
  const app = createApp(store, { username: 'fixture', passwordHash: 'unused' }, {
    closeConnection: async (id: string, afterClose?: () => Promise<void>) => {
      closedConnections.push(id)
      await afterClose?.()
    },
    closeRuntime: async (id: string, afterClose?: () => Promise<void>) => {
      closedRuntimes.push(id)
      await afterClose?.()
    },
  } as unknown as TerminalManager)
  const call = (path: string, method = 'GET', body?: unknown) =>
    app.request(`http://localhost${path}`, {
      method,
      headers: {
        Host: 'localhost',
        Origin: 'http://localhost',
        Authorization: 'Bearer connection-clear',
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const created = await call('/api/connections', 'POST', {
    name: 'Herdr',
    transport: 'local',
  })
  assert.equal(created.status, 201)
  const original = await created.json()
  const runtimeResponse = await call(`/api/connections/${original.id}/runtimes`, 'POST', {
    name: 'Herdr runtime',
    runtime: 'herdr',
    herdrSession: 'named',
    herdrSocket: '/fixture/custom.sock',
  })
  assert.equal(runtimeResponse.status, 201)
  const originalRuntime = await runtimeResponse.json()
  const runtimePath = `/api/runtimes/${originalRuntime.id}`
  const path = `/api/connections/${original.id}`
  const renamed = await call(path, 'PATCH', {
    transport: original.transport,
    name: 'Renamed',
    target: '',
    sshIdentityFile: '',
    sshKnownHostsFile: '',
  })
  assert.equal(renamed.status, 200)
  assert.equal((await renamed.json()).name, 'Renamed')
  assert.equal(closedConnections.length, 0)
  const runtimeSettings = { name: 'Renamed runtime', runtime: originalRuntime.runtime }
  const runtimeRename = await call(runtimePath, 'PATCH', runtimeSettings)
  assert.equal(runtimeRename.status, 200)
  const renamedBody = await runtimeRename.json()
  assert.equal(renamedBody.name, runtimeSettings.name)
  assert.equal(renamedBody.herdrSession, 'named')
  assert.deepEqual(closedRuntimes, [], 'renaming a runtime does not close its terminals')
  assert.equal(
    store.get<Runtime>('runtime', originalRuntime.id)?.herdrSocket,
    '/fixture/custom.sock',
  )
  const cleared = await call(runtimePath, 'PATCH', {
    ...runtimeSettings,
    herdrSession: '   ',
    herdrSocket: '',
  })
  assert.equal(cleared.status, 200)
  const clearBody = await cleared.json()
  for (const body of [
    clearBody,
    store.get<Record<string, unknown>>('runtime', originalRuntime.id)!,
  ]) {
    assert.equal(Object.hasOwn(body, 'herdrSession'), false)
    assert.equal(Object.hasOwn(body, 'herdrSocket'), false)
    assert.equal(body.name, 'Renamed runtime')
  }
  assert.deepEqual(closedRuntimes, [originalRuntime.id])
  assert.deepEqual(
    Object.keys(store.get<Record<string, unknown>>('runtime', originalRuntime.id)!).sort(),
    ['connectionId', 'id', 'name', 'runtime'],
    'a runtime is stored with its own fields only, never the connection join',
  )
  const state = await (await call('/api/state')).json()
  const connection = state.connections.find((value: { id: string }) => value.id === original.id)
  const runtime = state.runtimes.find((value: { id: string }) => value.id === originalRuntime.id)
  assert.equal(connection.name, 'Renamed')
  assert.equal(runtime.connectionId, original.id)
  assert.equal(Object.hasOwn(runtime, 'herdrSession'), false)
  assert.equal(Object.hasOwn(runtime, 'herdrSocket'), false)
  for (const body of [
    { ...runtimeSettings, herdrSocket: 'relative.sock' },
    { ...runtimeSettings, herdrSession: '..' },
    { ...runtimeSettings, herdrSocket: null },
  ])
    assert.equal((await call(runtimePath, 'PATCH', body)).status, 400)
  assert.equal((await call(path, 'PATCH', { runtime: 'core' })).status, 400)
  assert.equal(
    (await call(runtimePath, 'PATCH', { ...runtimeSettings, connectionId: 'other' })).status,
    400,
  )
  assert.equal((await call(path, 'PATCH', { herdrSession: 'other' })).status, 400)
  assert.equal(store.get<Connection>('connection', original.id)!.name, 'Renamed')
  assert.equal(
    Object.hasOwn(
      store.get<Record<string, unknown>>('runtime', originalRuntime.id)!,
      'herdrSocket',
    ),
    false,
  )
  const defaults = await call(`/api/connections/${original.id}/runtimes`, 'POST', {
    name: 'Default runtime',
    runtime: 'herdr',
    herdrSession: '',
    herdrSocket: '   ',
  })
  assert.equal(defaults.status, 201)
  const defaultBody = await defaults.json()
  assert.equal(Object.hasOwn(defaultBody, 'herdrSession'), false)
  assert.equal(Object.hasOwn(defaultBody, 'herdrSocket'), false)
  assert.equal(defaultBody.connectionId, original.id)
  assert.equal((await call(`/api/runtimes/${defaultBody.id}`, 'DELETE')).status, 200)
  assert.equal(store.get<Runtime>('runtime', defaultBody.id), undefined)
  assert.equal(store.get<Connection>('connection', original.id)?.name, 'Renamed')
  assert.deepEqual(closedRuntimes, [originalRuntime.id, defaultBody.id])
  assert.deepEqual(closedConnections, [])
})

test('connection identity preserves transport and SSH endpoint settings', () => {
  const local: Connection = { id: 'fixture', name: 'Local', transport: 'local' }
  assert.equal(
    connectionKey(local),
    connectionKey({
      ...local,
      name: 'Renamed',
      target: 'unused-host',
      sshIdentityFile: '/unused/key',
      sshKnownHostsFile: '/unused/known_hosts',
    }),
  )
  const remote: Connection = { ...local, transport: 'ssh', target: 'fixture.invalid' }
  assert.equal(
    connectionKey(remote),
    connectionKey({
      ...remote,
      name: 'Renamed',
      sshIdentityFile: '',
      sshKnownHostsFile: '',
    }),
  )
  for (const key of ['sshIdentityFile', 'sshKnownHostsFile'] as const) {
    assert.notEqual(connectionKey(remote), connectionKey({ ...remote, [key]: ' ' }))
    assert.notEqual(
      connectionKey({ ...remote, [key]: '/fixture/path ' }),
      connectionKey({ ...remote, [key]: '/fixture/path' }),
    )
  }
  for (const patch of [
    { id: 'other' },
    { target: 'other.invalid' },
    { transport: 'local' as const },
  ])
    assert.notEqual(connectionKey(remote), connectionKey({ ...remote, ...patch }))
})

test('a Canvas Connect connection gets a naming token at creation; launchers issue theirs', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-connection-token-'))
  const store = new Store(join(dir, 'state.db'))
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  store.addSession('token-session')
  const app = createApp(store, { username: 'fixture', passwordHash: 'unused' }, {
    closeConnection: async (_id: string, afterClose?: () => Promise<void>) => {
      await afterClose?.()
    },
  } as unknown as TerminalManager)
  const call = async (path: string, method = 'GET', body?: object) => {
    const response = await app.request(`http://localhost${path}`, {
      method,
      headers: {
        Host: 'localhost',
        Origin: 'http://localhost',
        Authorization: 'Bearer token-session',
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    assert.equal(response.status < 300, true, `${method} ${path}: ${await response.clone().text()}`)
    return response
  }
  const create = async (body: object) =>
    (await (await call('/api/connections', 'POST', body)).json()) as Connection & {
      token?: string
    }
  // A pairing URL needs a token when the connection is made; a launcher issues the one it runs.
  const paired = await create({ name: 'Paired', transport: 'connect' })
  assert.match(paired.token!, /^[A-Za-z0-9_-]{43}$/u)
  assert.equal(store.connectionForToken(paired.token!)?.id, paired.id)
  const local = await create({ name: 'Local', transport: 'local' })
  const ssh = await create({ name: 'SSH', transport: 'ssh', target: 'ssh://fixture@host.example' })
  for (const connection of [local, ssh])
    assert.equal(Object.hasOwn(connection, 'token'), false, 'its launcher issues the token it uses')
  assert.equal(
    (
      await app.request('http://localhost/api/state', {
        headers: { Authorization: `Bearer ${paired.token}` },
      })
    ).status,
    401,
    'a machine token never opens a browser session',
  )
  // Moving a connection to Canvas Connect pairs its machine again with a fresh token.
  const repaired = (await (
    await call(`/api/connections/${local.id}`, 'PATCH', { transport: 'connect' })
  ).json()) as Connection & { token: string }
  assert.match(repaired.token, /^[A-Za-z0-9_-]{43}$/u)
  assert.equal(store.connectionForToken(repaired.token)?.id, local.id)
  const reset = (await (
    await call(`/api/connections/${paired.id}/reset-pairing`, 'POST')
  ).json()) as { token: string }
  assert.equal(store.connectionForToken(paired.token!), undefined)
  assert.equal(store.connectionForToken(reset.token)?.id, paired.id)
  assert.equal(store.connectionForToken(repaired.token)?.id, local.id)
  // Removing a connection retires the token it handed out.
  await call(`/api/connections/${paired.id}`, 'DELETE')
  assert.equal(store.connectionForToken(reset.token), undefined)
  const state = (await (await call('/api/state')).json()) as { connections: Connection[] }
  assert.equal(state.connections.length, 2)
  for (const connection of state.connections)
    assert.equal(Object.hasOwn(connection, 'token'), false, 'tokens are only handed out on write')
})

test('wrong sign-ins stop sign-in for their own app only', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-sign-in-limit-'))
  const store = new Store(join(dir, 'state.db'))
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const account = { username: 'test', passwordHash: hashPassword('fixture-password') }
  const terminals = {} as unknown as TerminalManager
  const first = createApp(store, account, terminals),
    second = createApp(store, account, terminals)
  const login = (app: ReturnType<typeof createApp>, password: string) =>
    app.request('http://localhost/api/login', {
      method: 'POST',
      headers: { Host: 'localhost', 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'test', password }),
    })
  for (let index = 0; index < 10; index++) assert.equal((await login(first, 'wrong')).status, 401)
  assert.equal((await login(first, 'fixture-password')).status, 429)
  assert.equal((await login(second, 'fixture-password')).status, 200)
  assert.equal((await login(first, 'fixture-password')).status, 429)
})
