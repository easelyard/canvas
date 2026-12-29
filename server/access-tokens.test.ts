import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { AccessToken } from '../shared/access-tokens.ts'
import { isId } from '../shared/ids.ts'
import { Store } from './state.ts'
import { testApp } from './test-app.ts'
import { automationFixture } from './test-automation.ts'

const DAY = 86_400_000

/** An app with one signed-in browser, and requests to it by any credential. */
function fixture(t: TestContext) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  store.access.addSession('browser')
  const app = testApp(store)
  const request = (credential: string, method: string, path: string, body?: unknown) =>
    app.request(`http://localhost${path}`, {
      method,
      headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const list = async (): Promise<AccessToken[]> =>
    (await request('browser', 'GET', '/api/access-tokens')).json()
  const create = async (name: string, days: number | null = 30): Promise<string> => {
    const reply = await request('browser', 'POST', '/api/access-tokens', { name, days })
    assert.equal(reply.status, 201)
    return (await reply.json()).token
  }
  return { store, app, request, list, create }
}

test('a token is shown once and listed without it', async (t) => {
  const { store, request, list, create } = fixture(t)
  const token = await create(' Grafana ')
  assert.match(token, /^cvpt_[0-9a-hjkmnp-tv-z]{32}$/u)
  await create('forever', null)
  const [forever, grafana] = await list()
  assert.equal(grafana!.name, 'Grafana')
  assert(isId('accessToken', grafana!.id))
  assert.equal(grafana!.expiresAt, grafana!.createdAt + 30 * DAY)
  assert.equal(grafana!.usedAt, null)
  assert.equal(forever!.expiresAt, null)
  const stored = JSON.stringify(store.db.prepare('SELECT * FROM access_tokens').all())
  assert(!stored.includes(token) && !JSON.stringify(await list()).includes(token))
  for (const body of [
    { name: ' ', days: 30 },
    { name: 'x', days: 31 },
    { name: 'x'.repeat(101), days: 30 },
  ])
    assert.equal((await request('browser', 'POST', '/api/access-tokens', body)).status, 400)
})

test('a token reads, and every route that writes refuses it', async (t) => {
  const { store, app, request, create } = fixture(t)
  const token = await create('reader')
  assert.equal((await request(token, 'GET', '/api/state')).status, 200)
  assert.equal((await request(token, 'HEAD', '/api/state')).status, 200)
  // What anyone may ask without signing in, each by a credential of its own.
  const open = new Set(['/api/login', '/api/connect/pair'])
  const writes = app.routes.filter(
    ({ method, path }) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !open.has(path),
  )
  assert(writes.length > 50)
  for (const { method, path } of writes) {
    const reply = await request(token, method, path.replaceAll(/:\w+/gu, 'x'), {})
    assert.equal(reply.status, 403, `${method} ${path}`)
  }
  for (const path of [
    '/api/access-tokens',
    '/api/live/servers',
    '/api/live/servers/asciinema.org/authorization',
    '/api/live/servers/asciinema.org/streams',
  ]) {
    const reply = await request(token, 'GET', path)
    assert.equal(reply.status, 403, `GET ${path}`)
  }
  assert(!store.access.hasSession(token), 'sockets and uploads take sessions only')
  assert.deepEqual(store.presence.list().length, 1, 'a token is no device')
})

test('a token stops at its expiry or deletion, and its event stream with it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { store, request, list, create } = fixture(t)
  const read = async (token: string) => (await request(token, 'GET', '/api/state')).status
  const short = await create('short')
  const kept = await create('kept', null)
  assert.equal(await read(short), 200)
  const used = (await list()).find(({ name }) => name === 'short')!.usedAt!
  assert.equal(used, Date.now())
  t.mock.timers.tick(59_000)
  await read(short)
  assert.equal((await list()).find(({ name }) => name === 'short')!.usedAt, used)
  t.mock.timers.tick(1_000)
  await read(short)
  assert.equal((await list()).find(({ name }) => name === 'short')!.usedAt, used + 60_000)

  const events = await request(kept, 'GET', '/api/events')
  const text = events.text()
  const { id } = (await list()).find(({ name }) => name === 'kept')!
  assert.equal((await request('browser', 'DELETE', `/api/access-tokens/${id}`)).status, 200)
  assert.match(await text, /event: unauthorized/u)
  assert.equal(await read(kept), 401)

  t.mock.timers.tick(30 * DAY)
  assert.equal(await read(short), 401)
  store.access.addSession('browser')
  assert.deepEqual(
    (await list()).map(({ name }) => name),
    ['short'],
    'an expired token stays until it is deleted',
  )
})

test('a token reads the text of a terminal, without a session or a browser on it', async (t) => {
  const f = await automationFixture(t)
  const token = f.store.access.addAccessToken('reader', null)
  const app = testApp(f.store, { automation: f.automation })
  const read = (id: string, query = '') =>
    app.request(`http://localhost/api/terminals/${id}/text${query}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  const id = f.terminalId('build')
  const reply = await read(id, '?lines=20')
  assert.equal(reply.status, 200)
  const call = f.calls.at(-1)!
  assert.equal(call.op, 'read')
  assert.equal(call.lines, 20)
  assert.equal(typeof call.terminal, 'string')
  assert.ok(call.terminal.length > 0)
  assert.deepEqual(await reply.json(), { text: `screen of ${call.terminal}`, complete: true })
  assert.equal((await read(id, '?lines=-1')).status, 400)
  f.store.directory.remove(id)
  assert.equal((await read(id)).status, 404)
})
