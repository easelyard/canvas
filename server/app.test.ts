import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from './app.ts'
import { connectionKey, type Connection, type Runtime } from './model.ts'
import { Store } from './state.ts'
import { hashPassword } from './auth.ts'
import type { TerminalManager } from './terminals.ts'
import { buildInfo } from './build-info.ts'

const password = 'fixture-password'
const account = { username: 'test', passwordHash: hashPassword(password) }

/** An app over an empty store, and requests to it as a signed-in browser would make them. */
function fixture(t: TestContext) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  store.access.addSession('browser')
  const closed: string[] = []
  const close = async (id: string, afterClose?: () => Promise<void>) => {
    closed.push(id)
    await afterClose?.()
  }
  const app = createApp(store, account, {
    closeConnection: close,
    closeRuntime: close,
  } as unknown as TerminalManager)
  const call = (
    path: string,
    method = 'GET',
    body?: unknown,
    headers: Record<string, string> = { Authorization: 'Bearer browser' },
  ) =>
    app.request(`http://localhost/api${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Host: 'localhost',
        Origin: 'http://localhost',
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  /** The body of a request that must succeed. */
  const json = async (...request: Parameters<typeof call>) => {
    const response = await call(...request)
    assert(response.ok, `${request[1]} ${request[0]}: ${await response.clone().text()}`)
    return response.json()
  }
  return { store, app, closed, call, json }
}

test('only a bearer session from sign-in opens the API, and signing out ends it', async (t) => {
  const f = fixture(t)
  const login = (secret: string, headers: Record<string, string> = {}) =>
    f.call('/login', 'POST', { username: 'test', password: secret }, headers)
  const probe = await f.call('/session', 'GET', undefined, {})
  assert.equal(probe.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await probe.json(), {
    authenticated: false,
    username: 'test',
    server: buildInfo,
  })
  assert.equal((await f.call('/state', 'GET', undefined, {})).status, 401)
  assert.equal((await f.app.request('http://localhost/')).status, 404, 'only the API needs one')
  assert.equal((await login('wrong')).status, 401)
  assert.equal((await login(password, { Origin: 'https://evil.example' })).status, 403)

  const signedIn = await login(password)
  assert.equal(signedIn.status, 200)
  assert.equal(signedIn.headers.get('set-cookie'), null)
  const { token, expiresAt } = await signedIn.json()
  assert.match(token, /^[A-Za-z0-9_-]{43}$/u)
  assert(expiresAt > Date.now() + 6 * 86400_000)
  assert.equal(
    (await f.call('/state', 'GET', undefined, { Cookie: `canvas_session=${token}` })).status,
    401,
  )
  const headers = { Authorization: `Bearer ${token}` }
  assert.equal((await f.json('/session', 'GET', undefined, headers)).authenticated, true)
  assert.equal((await f.call('/logout', 'POST', {}, headers)).status, 200)
  assert.deepEqual(f.closed, [], "signing out leaves other sessions' terminals open")
  assert.equal((await f.call('/state', 'GET', undefined, headers)).status, 401)
})

test('canvases are created and renamed, and cards change through their own routes', async (t) => {
  const f = fixture(t)
  const created = await f.call('/canvases', 'POST', { name: 'Investigation', nodes: [] })
  assert.equal(created.status, 201)
  const path = `/canvases/${(await created.json()).id}`
  assert.equal((await f.call(path, 'PATCH', { name: 'Renamed' })).status, 200)
  assert.equal(f.store.list<{ name: string }>('canvas')[0]!.name, 'Renamed')
  assert.equal((await f.call(path, 'PATCH', { nodes: [] })).status, 400)
})

test('empty runtime settings clear overrides, omitted ones stay, and invalid ones are refused', async (t) => {
  const f = fixture(t)
  const connection = await f.json('/connections', 'POST', { name: 'Machine', transport: 'local' })
  const option = { name: 'Bad', transport: 'ssh', target: '-oProxyCommand=evil' }
  assert.equal((await f.call('/connections', 'POST', option)).status, 400)
  const connectionPath = `/connections/${connection.id}`
  const runtime = await f.json(`${connectionPath}/runtimes`, 'POST', {
    name: 'Named',
    runtime: 'herdr',
    herdrSession: 'named',
    herdrSocket: '/fixture/custom.sock',
  })
  const runtimePath = `/runtimes/${runtime.id}`
  const stored = () => f.store.get<Runtime>('runtime', runtime.id)

  await f.json(connectionPath, 'PATCH', { transport: 'local', name: 'Renamed', target: '' })
  const settings = { name: 'Renamed runtime', runtime: 'herdr' }
  await f.json(runtimePath, 'PATCH', settings)
  assert.deepEqual(stored(), { ...runtime, name: 'Renamed runtime' })
  assert.deepEqual(f.closed, [], 'a new name closes no terminals')

  await f.json(runtimePath, 'PATCH', { ...settings, herdrSession: '   ', herdrSocket: '' })
  const cleared = { id: runtime.id, connectionId: connection.id, ...settings }
  assert.deepEqual(stored(), cleared, 'only its own fields are stored')
  assert.deepEqual(f.closed, [runtime.id])

  for (const [path, body] of [
    [runtimePath, { ...settings, herdrSocket: 'relative.sock' }],
    [runtimePath, { ...settings, herdrSession: '..' }],
    [runtimePath, { ...settings, herdrSocket: null }],
    [runtimePath, { ...settings, connectionId: 'other' }],
    [connectionPath, { herdrSession: 'other' }],
  ] as const)
    assert.equal((await f.call(path, 'PATCH', body)).status, 400, JSON.stringify(body))
  assert.deepEqual(stored(), cleared)
  assert.equal(f.store.get<Connection>('connection', connection.id)!.name, 'Renamed')

  assert.equal((await f.call(runtimePath, 'DELETE')).status, 200)
  assert.equal(stored(), undefined)
  assert(f.store.get('connection', connection.id))
  assert.deepEqual(f.closed, [runtime.id, runtime.id], 'its connection stays open')
})

test('a connection is the same while its endpoint is, whatever its name or unused settings', () => {
  const local: Connection = { id: 'fixture', name: 'Local', transport: 'local' }
  const remote: Connection = { ...local, transport: 'ssh', target: 'fixture.invalid' }
  const unused = { target: 'unused', sshIdentityFile: '/unused', sshKnownHostsFile: '/unused' }
  assert.equal(connectionKey(local), connectionKey({ ...local, ...unused, name: 'Renamed' }))
  assert.equal(
    connectionKey(remote),
    connectionKey({ ...remote, name: 'Renamed', sshIdentityFile: '', sshKnownHostsFile: '' }),
  )
  for (const patch of [
    { id: 'other' },
    { target: 'other.invalid' },
    { transport: 'local' as const },
    { sshIdentityFile: '/fixture/key' },
    { sshKnownHostsFile: '/fixture/known_hosts' },
  ])
    assert.notEqual(connectionKey(remote), connectionKey({ ...remote, ...patch }))
})

test('Canvas Connect exchanges a single-use pairing code for a machine token', async (t) => {
  const f = fixture(t)
  const create = (body: object) => f.json('/connections', 'POST', body)
  const claim = (code: string, connectionId?: string) =>
    f.call('/connect/pair', 'POST', { connectionId }, { Authorization: `Bearer ${code}` })
  const paired = await create({ name: 'Paired', transport: 'connect' })
  assert.match(paired.code, /^[A-Za-z0-9_-]{43}$/u)
  assert.equal(paired.token, undefined)
  assert.equal(f.store.access.connectionForToken(paired.code), undefined)
  const local = await create({ name: 'Local', transport: 'local' })
  const ssh = await create({ name: 'SSH', transport: 'ssh', target: 'ssh://fixture@host.example' })
  for (const connection of [local, ssh])
    assert.equal(connection.code, undefined, 'launchers need no pairing code')

  assert.equal((await claim(paired.code, local.id)).status, 409)
  const { token } = await (await claim(paired.code)).json()
  assert.equal(f.store.access.connectionForToken(token)?.id, paired.id)
  assert.equal((await claim(paired.code)).status, 401)
  assert.equal((await claim(token)).status, 401)
  assert.equal(
    (await f.call('/state', 'GET', undefined, { Authorization: `Bearer ${token}` })).status,
    401,
    'a machine token never opens a browser session',
  )

  const path = `/connections/${paired.id}`
  const pending = await f.json(`${path}/reset-pairing`, 'POST')
  assert.equal(f.store.access.connectionForToken(token), undefined)
  const next = await f.json(`${path}/reset-pairing`, 'POST')
  assert.equal((await claim(pending.code)).status, 401)
  const replacement = await (await claim(next.code, paired.id)).json()
  assert.equal(f.store.access.connectionForToken(replacement.token)?.id, paired.id)
  await f.json(path, 'DELETE')
  assert.equal(f.store.access.connectionForToken(replacement.token), undefined)

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const moved = await f.json(`/connections/${local.id}`, 'PATCH', { transport: 'connect' })
  t.mock.timers.tick(10 * 60_000)
  assert.equal((await claim(moved.code)).status, 401)
  const state = (await f.json('/state')) as { connections: Connection[] }
  assert.equal(state.connections.length, 2)
  for (const connection of state.connections)
    assert(!('token' in connection || 'code' in connection))
})

test('wrong sign-ins stop sign-in for their own app only', async (t) => {
  const [first, second] = [fixture(t), fixture(t)]
  const login = async ({ call }: typeof first, secret: string) =>
    (await call('/login', 'POST', { username: 'test', password: secret }, {})).status
  for (let index = 0; index < 10; index++) assert.equal(await login(first, 'wrong'), 401)
  assert.equal(await login(first, password), 429)
  assert.equal(await login(second, password), 200)
})
