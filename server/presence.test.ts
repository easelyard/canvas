import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEVICE_QUIET_MS, type DeviceEvent } from '../shared/presence.ts'
import { Store } from './state.ts'
import { testApp } from './test-app.ts'

const profile = {
  name: 'Desk',
  color: '#123456',
  avatar: 'data:image/png;base64,AAAA',
}
const view = { canvas: { id: 'overview', name: 'Overview' }, width: 840, height: 600 }

test('a stream owns one visible view and sends only changed avatars, even to a slow reader', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const id = store.access.addSession('first')
  const other = store.access.addSession('second')
  const app = testApp(store)
  const request = (path: string, method = 'GET', body?: unknown, session = 'first') =>
    app.request('http://localhost/api/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + session, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const stream = (await request('events')).body!.getReader()
  const next = async () => {
    const text = new TextDecoder().decode((await stream.read()).value)
    return JSON.parse(/event: devices\ndata: (.+)/.exec(text)![1]!) as DeviceEvent
  }
  const { pageKey } = await next()
  const report = { pageKey, profile, view, interaction: true }
  assert.equal((await request('presence', 'POST', report, 'second')).status, 409)
  assert.equal((await request('presence', 'POST', report)).status, 200)
  const avatar = 'data:image/webp;base64,BBBB'
  await request('presence', 'POST', { ...report, profile: { ...profile, avatar } })
  await request('presence', 'POST', { pageKey, view })
  assert.equal((await next()).devices[0].avatar, profile.avatar)
  assert.equal((await next()).devices[0].avatar, avatar)
  const history = 'devices/' + id + '/history'
  assert.deepEqual(await (await request(history)).json(), store.presence.history(id))
  assert.equal((await request(history, 'DELETE')).status, 200)
  const [device] = (await next()).devices
  assert.equal(device.avatar, '')
  assert.equal(device.views.length, 1)
  assert.deepEqual(device.recent, [])
  store.access.removeOtherSessions('second')
  assert.deepEqual(
    store.presence.list().map((d) => d.id),
    [other],
  )
  assert.match(new TextDecoder().decode((await stream.read()).value), /event: unauthorized/)
})

test('passive updates cannot take focus and delayed writes cannot reopen a hidden page', (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const id = store.access.addSession('session')
  const presence = store.presence
  using first = presence.open('session', () => {})
  using second = presence.open('session', () => {})
  const pageKey = second.pageKey
  presence.update('session', { pageKey: first.pageKey, profile, view, interaction: true })
  presence.update('session', { pageKey, profile, view: { ...view, width: 400 } })
  assert.equal(presence.list()[0].views[0].width, 840)
  presence.update('session', {
    pageKey,
    view: { ...view, canvas: { id: 'working-set', name: 'Working set' } },
  })
  assert.equal(presence.list()[0].views.length, 2)
  presence.update('session', { pageKey, view: null, sequence: 3 })
  presence.update('session', { pageKey, view, sequence: 2, interaction: true })
  first[Symbol.dispose]()
  assert.equal(presence.update('session', { pageKey: first.pageKey, profile, view }), false)
  assert.deepEqual(presence.list()[0].views, [])
  assert.equal(presence.history(id).items.length, 1)
})

test('history merges only the latest matching target, groups by quiet time and obeys global limits', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const store = new Store(':memory:')
  t.after(() => store.close())
  const id = store.access.addSession('session')
  const presence = store.presence
  using stream = presence.open('session', () => {})
  const visit = (card: string) =>
    presence.update('session', {
      pageKey: stream.pageKey,
      profile,
      view: { ...view, card: { kind: 'terminal', id: card } },
      interaction: true,
    })
  const start = Date.now()
  visit('A')
  t.mock.timers.tick(1000)
  visit('A')
  visit('B')
  visit('A')
  t.mock.timers.tick(DEVICE_QUIET_MS + 1)
  visit('A')
  const first = presence.history(id, undefined, 2)
  const rest = presence.history(id, first.next)
  assert.deepEqual(
    [...first.items, ...rest.items].map((row) => row.card?.id),
    ['A', 'A', 'B', 'A'],
  )
  assert.deepEqual(
    presence.list()[0].recent.map((row) => row.startedAt),
    [Date.now(), start],
  )
  store.access.addSession('other')
  using other = presence.open('other', () => {})
  presence.update('other', { pageKey: other.pageKey, profile, view, interaction: true })
  store.updateSettings({ devices: { historyRows: 2 } })
  assert.equal(presence.history(id).items.length, 1)
  store.updateSettings({ devices: { historyHours: 1 } })
  t.mock.timers.tick(3_600_000)
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM device_activity').get()!.n, 0)
  store.updateSettings({ devices: { historyHours: 0 } })
  visit('C')
  assert.deepEqual(presence.history(id).items, [])
  assert.equal(presence.list().find((d) => d.id === id)?.views[0].card?.id, 'C')
})

test('forgetting signed-out devices preserves history for devices that signed in again', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  function record(key: string) {
    const id = store.access.addSession(key, key)
    using page = store.presence.open(key, () => {})
    store.presence.update(key, { pageKey: page.pageKey, profile, view, interaction: true })
    store.access.removeSession(key)
    return id
  }
  const first = record('first'),
    second = record('second'),
    third = record('third')
  store.access.addSession('new', 'first')
  const app = testApp(store)
  const clear = (id?: string) =>
    app.request('http://localhost/api/devices/signed-out' + (id ? '?id=' + id : ''), {
      method: 'DELETE',
      headers: { Authorization: 'Bearer new', 'Content-Type': 'application/json' },
    })
  assert.equal((await clear(first)).status, 200)
  assert.equal((await clear(second)).status, 200)
  assert.equal(store.presence.history(second).items.length, 0)
  assert.equal(store.presence.history(third).items.length, 1)
  assert.equal((await clear()).status, 200)
  assert.equal(store.presence.history(first).items.length, 1)
  assert.deepEqual(
    store.presence.list().map((d) => d.id),
    [first],
  )
})

test('a device is signed out when its session expires', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const store = new Store(':memory:')
  t.after(() => store.close())
  // Keep the activity, so the device row stays and only its sign-in status changes.
  store.updateSettings({ devices: { historyHours: 8760 } })
  const key = 'key'
  const id = store.access.addSession('first', key)
  let published = 0
  using stream = store.presence.open('first', () => published++)
  store.presence.update('first', { pageKey: stream.pageKey, profile, view, interaction: true })
  store.access.removeSession('first')
  const signedIn = () => store.presence.list().find((device) => device.id === id)?.signedIn
  assert.equal(signedIn(), false, 'its history outlives the session')
  store.access.addSession('second', key)
  assert.equal(signedIn(), true, 'signing in again reuses the device')
  t.mock.timers.tick(7 * 86_400_000 - 1)
  assert.equal(signedIn(), true, 'the session is still valid just before it expires')
  await Promise.resolve()
  published = 0
  t.mock.timers.tick(2)
  await Promise.resolve()
  assert.equal(published, 1, 'the expiry timer publishes the sign-out before anyone lists devices')
  assert.equal(signedIn(), false, 'the expiry timer signs the device out')
})
