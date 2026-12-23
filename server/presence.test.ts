import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEVICE_QUIET_MS, type DeviceEvent } from '../shared/presence.ts'
import { createApp } from './app.ts'
import { Store } from './state.ts'
import type { TerminalManager } from './terminals.ts'

const profile = {
  id: 'cvd_111111111111',
  name: 'Desk',
  color: '#123456',
  avatar: 'data:image/png;base64,AAAA',
}
const view = { canvas: { id: 'overview', name: 'Overview' }, width: 840, height: 600 }

test('a stream owns one visible view and sends only changed avatars, even to a slow reader', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  store.access.addSession('first')
  store.access.addSession('second')
  const app = createApp(store, { username: 'fixture', passwordHash: 'unused' }, {
    notifications: { subscribe: () => ({ [Symbol.dispose]() {} }) },
  } as unknown as TerminalManager)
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
  const history = 'devices/' + profile.id + '/history'
  assert.deepEqual(await (await request(history)).json(), store.presence.history(profile.id))
  assert.equal((await request(history, 'DELETE')).status, 200)
  const [device] = (await next()).devices
  assert.equal(device.avatar, '')
  assert.equal(device.views.length, 1)
  assert.deepEqual(device.recent, [])
  store.access.removeOtherSessions('second')
  assert.deepEqual(store.presence.list(), [])
  assert.match(new TextDecoder().decode((await stream.read()).value), /event: unauthorized/)
})

test('passive updates cannot take focus and delayed writes cannot reopen a hidden page', (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  store.access.addSession('session')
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
  assert.equal(presence.history(profile.id).items.length, 1)
})

test('history merges only the latest matching target, groups by quiet time and obeys global limits', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const store = new Store(':memory:')
  t.after(() => store.close())
  store.access.addSession('session')
  const presence = store.presence
  using stream = presence.open('session', () => {})
  const visit = (id: string, device = profile) =>
    presence.update('session', {
      pageKey: stream.pageKey,
      profile: device,
      view: { ...view, card: { kind: 'terminal', id } },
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
  const first = presence.history(profile.id, undefined, 2)
  const rest = presence.history(profile.id, first.next)
  assert.deepEqual(
    [...first.items, ...rest.items].map((row) => row.card?.id),
    ['A', 'A', 'B', 'A'],
  )
  assert.deepEqual(
    presence.list()[0].recent.map((row) => row.startedAt),
    [Date.now(), start],
  )
  visit('B', { ...profile, id: 'cvd_222222222222' })
  store.updateSettings({ devices: { historyRows: 2 } })
  assert.equal(presence.history(profile.id).items.length, 1)
  store.updateSettings({ devices: { historyHours: 1 } })
  t.mock.timers.tick(3_600_000)
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM device_activity').get()!.n, 0)
  store.updateSettings({ devices: { historyHours: 0 } })
  visit('C')
  assert.deepEqual(presence.history(profile.id).items, [])
  assert.equal(presence.list()[0].views[0].card?.id, 'C')
})
