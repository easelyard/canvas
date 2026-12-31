import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Events } from './channels.ts'
import type { SharedState, Canvas } from './model.ts'
import type { RuntimeSnapshot } from './runtime.ts'
import { Store } from './state.ts'
import type { TerminalManager } from './terminals.ts'
import type { CanvasNotification } from '../shared/notification.ts'
import { testCanvasId, testConnectionId } from './test-ids.ts'
import { createTestRuntime } from './test-runtime.ts'
import { testApp } from './test-app.ts'

/** Ordered writes carry their page and sequence number. */
let writes = 0
function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'canvas-sync-'))
  const store = new Store(join(directory, 'canvas.db'))
  const notifications = new Set<(notification: CanvasNotification) => void>()
  const app = testApp(store, {
    terminals: {
      notifications: {
        subscribe: (listener: (notification: CanvasNotification) => void) => {
          notifications.add(listener)
          return { [Symbol.dispose]: () => void notifications.delete(listener) }
        },
      } as TerminalManager['notifications'],
    },
  })
  store.access.addSession('first')
  store.access.addSession('second')
  t.after(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const request = (path: string, method = 'GET', body?: unknown, session = 'first') =>
    app.request(`http://localhost${path}`, {
      method,
      headers: {
        Host: 'localhost',
        Authorization: `Bearer ${session}`,
        'Content-Type': 'application/json',
        'Canvas-Write': `test.${++writes}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  async function subscribe(session = 'first') {
    const response = await request('/api/events', 'GET', undefined, session)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'text/event-stream')
    const reader = response.body!.getReader()
    t.after(() => reader.cancel())
    return {
      cancel: () => reader.cancel(),
      async next() {
        let timer: ReturnType<typeof setTimeout>
        try {
          const result = await Promise.race([
            reader.read(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error('SSE message timed out')), 2000)
            }),
          ])
          if (result.done) return { event: 'closed', state: undefined }
          const text = new TextDecoder().decode(result.value)
          return {
            event: /^event: (.+)$/m.exec(text)?.[1],
            state: JSON.parse(/^data: (.+)$/m.exec(text)?.[1] || '{}') as SharedState,
          }
        } finally {
          clearTimeout(timer!)
        }
      },
    }
  }
  return {
    store,
    request,
    subscribe,
    notifications,
    notify: (notification: CanvasNotification) => {
      for (const listener of notifications) listener(notification)
    },
  }
}

test('authenticated browsers receive the same state and reconnect at the latest revision', async (t) => {
  const f = fixture(t)
  assert.equal((await f.request('/api/events', 'GET', undefined, 'invalid')).status, 401)
  const first = await f.subscribe(),
    second = await f.subscribe('second')
  assert.deepEqual((await first.next()).state, (await second.next()).state)
  const created = (await (
    await f.request('/api/canvases', 'POST', { name: 'Shared', nodes: [] })
  ).json()) as Canvas
  const a = (await first.next()).state!,
    b = (await second.next()).state!
  assert.deepEqual(a, b)
  assert.equal(a.canvases[0]?.id, created.id)
  await f.request(`/api/canvases/${created.id}`, 'PATCH', { name: 'Renamed' })
  const renamed = (await first.next()).state!
  assert.equal(renamed.canvases[0]?.name, 'Renamed')
  assert.deepEqual(renamed, (await second.next()).state)
  assert.ok(renamed.revision > a.revision)
  await second.cancel()
  await f.request(`/api/canvases/${created.id}`, 'DELETE')
  await first.next()
  const reconnected = await f.subscribe('second')
  assert.deepEqual((await reconnected.next()).state?.canvases, [])
})

test('slow readers receive the latest state without an unbounded mutation queue', async (t) => {
  const f = fixture(t),
    stream = await f.subscribe()
  for (let index = 0; index < 50; index++)
    f.store.canvases.save({
      id: 'coalesced-fixture',
      name: `Update ${index}`,
      nodes: [],
    })
  await stream.next()
  const latest = (await stream.next()).state!
  assert.equal(latest.canvases[0]?.name, 'Update 49')
  assert.equal(latest.revision, 50)
})

test('live notifications reach authenticated subscribers, coalesce by pane and retire with their sessions', async (t) => {
  const f = fixture(t),
    connectionId = testConnectionId()
  const connection = f.store.saveConnection({
    id: connectionId,
    name: 'Synthetic connection',
    transport: 'local',
  })
  const runtime = createTestRuntime(f.store, connection)
  const first = await f.subscribe(),
    second = await f.subscribe('second')
  await first.next()
  await second.next()
  assert.equal(f.notifications.size, 2)
  const event = (id: string): CanvasNotification => ({
    id,
    connectionId,
    kind: 'custom',
    title: id,
  })
  f.notify({ ...event('unknown-connection'), connectionId: randomUUID() })
  f.notify(event('live'))
  assert.deepEqual(await first.next(), { event: 'notification', state: event('live') })
  assert.deepEqual(await second.next(), { event: 'notification', state: event('live') })
  await first.cancel()
  assert.equal(f.notifications.size, 1)

  // A slow browser hears a pane as it last stood: what a burst passed through is not replayed.
  for (let index = 0; index < 40; index++)
    f.notify({
      ...event(`burst-${index}`),
      runtimeId: runtime.id,
      terminalId: 'cvt_111111111111',
      paneId: 'pane',
    })
  const received: string[] = []
  for (let index = 0; index < 40; index++) {
    const next = (await second.next()).state as unknown as CanvasNotification
    assert.equal(next.connectionId, connectionId)
    received.push(next.id)
    if (next.id === 'burst-39') break
  }
  assert.equal(received.at(-1), 'burst-39', 'the pane is heard as it last stood')
  assert.ok(received.length < 40, 'the notices it passed through are coalesced, not queued')
  assert.deepEqual(
    received.slice(0, -1),
    Array.from({ length: received.length - 1 }, (_, index) => `burst-${index}`),
    'what was sent before the last is in order and never repeats',
  )

  const returned = await f.subscribe()
  assert.equal(
    (await returned.next()).event,
    'state',
    'new streams start with state, never notification history',
  )
  f.notify(event('fresh'))
  assert.deepEqual(await returned.next(), { event: 'notification', state: event('fresh') })
  await second.next()
  f.store.access.removeSession('second')
  assert.equal((await second.next()).event, 'unauthorized')
  assert.equal((await second.next()).event, 'closed')
  assert.equal(f.notifications.size, 1)
  await returned.cancel()
  assert.equal(f.notifications.size, 0)
})

test('logout and expiry close only the affected browser subscriptions', async (t) => {
  const f = fixture(t),
    first = await f.subscribe(),
    second = await f.subscribe('second')
  await first.next()
  await second.next()
  assert.equal(f.store.listenerCount('change'), 2)
  assert.equal((await f.request('/api/logout', 'POST')).status, 200)
  assert.equal((await first.next()).event, 'unauthorized')
  assert.equal((await first.next()).event, 'closed')
  assert.equal(f.store.listenerCount('change'), 1)
  assert.equal((await second.next()).event, 'devices')
  f.store.canvases.save({ id: testCanvasId(), name: 'Other browser remains connected', nodes: [] })
  assert.equal((await second.next()).state?.canvases.length, 1)
  f.store.db.exec('UPDATE sessions SET expires=0')
  f.store.emit('sessions')
  assert.equal((await second.next()).event, 'unauthorized')
  assert.equal(f.store.listenerCount('change'), 0)
})

test('concurrent layout, membership and name edits merge against the latest canvas', async (t) => {
  const f = fixture(t)
  const connection = f.store.saveConnection({
    id: testConnectionId(),
    name: 'Shared runtime machine',
    transport: 'local',
  })
  const runtime = createTestRuntime(f.store, connection)
  const node = (windowId: string) => ({
    id: f.store.directory.register(runtime.id, 'space', windowId, 'Build'),
    type: 'terminal' as const,
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  })
  const first = node('first'),
    second = node('second')
  const canvas = f.store.canvases.save({
    id: testCanvasId(),
    name: 'Shared',
    nodes: [first, second],
  })
  const path = `/api/canvases/${canvas.id}`
  assert.equal(
    (
      await f.request(`${path}/layout`, 'PATCH', {
        nodes: [{ id: first.id, x: 42 }],
      })
    ).status,
    200,
  )
  await f.request(path, 'PATCH', { name: 'Renamed' }, 'second')
  await f.request(`${path}/nodes`, 'POST', { nodes: [node('third')] }, 'second')
  await f.request(`${path}/layout`, 'PATCH', {
    nodes: [{ id: second.id, width: 720 }],
  })
  const shared = f.store.canvases.get(canvas.id)!
  assert.equal(shared.name, 'Renamed')
  assert.equal(shared.nodes.length, 3)
  assert.equal(shared.nodes[0]?.x, 42)
  assert.equal(shared.nodes[1]?.width, 720)
  await f.request(`${path}/nodes/${first.id}`, 'DELETE', undefined, 'second')
  await f.request(`${path}/layout`, 'PATCH', {
    nodes: [{ id: first.id, x: 99 }],
  })
  assert.equal(
    f.store.canvases.get(canvas.id)!.nodes.some((item) => item.id === first.id),
    false,
  )
})

test('events stream sends state and devices before replaying cached topology only to the new stream', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  store.access.addSession('first')
  store.access.addSession('second')
  const changes = new Events<RuntimeSnapshot>()
  const cached: RuntimeSnapshot = {
    id: 'rt_111111111111',
    name: 'Herdr',
    runtime: 'herdr',
    status: 'online',
    readAt: 100,
    readSequence: 1,
    revision: 0,
    spaces: [],
  }
  let views = 0
  const app = testApp(store, {
    watchers: {
      changes,
      current: () => [cached],
      view: () => {
        views++
        return { [Symbol.dispose]() {} }
      },
      sync() {},
      refreshAll() {},
    },
  })
  const open = async (session: string) => {
    const response = await app.request('http://localhost/api/events', {
      headers: { Host: 'localhost', Authorization: `Bearer ${session}` },
    })
    assert.equal(response.status, 200)
    const reader = response.body!.getReader()
    t.after(() => reader.cancel())
    return reader
  }
  const readFrames = async (
    reader: ReadableStreamDefaultReader<Uint8Array>,
    targetCount: number,
  ) => {
    const decoder = new TextDecoder()
    let buffer = ''
    const events: Array<{ event: string; data: unknown }> = []
    while (events.length < targetCount) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let split = buffer.indexOf('\n\n')
      while (split !== -1) {
        const block = buffer.slice(0, split)
        buffer = buffer.slice(split + 2)
        const event = /^event: (.+)$/m.exec(block)?.[1]
        const data = /^data: (.+)$/m.exec(block)?.[1]
        if (event && data) events.push({ event, data: JSON.parse(data) })
        split = buffer.indexOf('\n\n')
      }
    }
    return events
  }
  const first = await open('first')
  const initial = await readFrames(first, 3)
  assert.deepEqual(
    initial.map((frame) => frame.event),
    ['state', 'devices', 'topology'],
  )
  assert.deepEqual(initial[2]!.data, cached)
  assert.equal(views, 1)

  const second = await open('second')
  const secondInitial = await readFrames(second, 3)
  assert.deepEqual(
    secondInitial.map((frame) => frame.event),
    ['state', 'devices', 'topology'],
  )
  assert.equal(views, 2)
  // First stream does not receive a redundant topology broadcast when second opens.
  store.canvases.save({ id: 'after-second', name: 'After', nodes: [] })
  const firstUpdate = await readFrames(first, 1)
  assert.equal(firstUpdate[0]!.event, 'state')
})
