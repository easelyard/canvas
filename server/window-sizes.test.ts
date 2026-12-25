import { createTestNote } from './test-note.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Canvas, SharedState } from './model.ts'
import { Store } from './state.ts'
import { defaultSettings } from '../shared/settings.ts'
import { testCanvasId, testRuntimeId, testConnectionId } from './test-ids.ts'
import { testApp } from './test-app.ts'

/** Ordered writes carry their page and sequence number. */
let writes = 0
test('terminal presentation dimensions are shared across canvases while positions and notes stay local', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-shared-sizes-')),
    store = new Store(join(dir, 'state.db'))
  const app = testApp(store, {
    terminals: {
      closeConnection: async (_id: string, afterClose?: () => Promise<void>) => {
        await afterClose?.()
      },
    },
  })
  store.access.addSession('test')
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const request = (path: string, method = 'GET', body?: unknown) =>
    app.request(`http://localhost${path}`, {
      method,
      headers: {
        Host: 'localhost',
        Authorization: 'Bearer test',
        'Content-Type': 'application/json',
        'Canvas-Write': `test.${++writes}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const connectionId = testConnectionId(),
    runtimeId = testRuntimeId(),
    windowId = 'generation:@1'
  store.saveConnection({ id: connectionId, name: 'Connection', transport: 'local' })
  store.saveRuntime({ id: runtimeId, connectionId, name: 'Herdr', runtime: 'herdr' })
  const terminalId = store.directory.register(runtimeId, 'space', windowId, 'Build')
  const key = terminalId
  const node = (_id: string, width = 900) => ({
    id: terminalId,
    type: 'terminal' as const,
    x: 10,
    y: 20,
    width,
    height: 600,
  })
  const create = async (name: string, nodes: unknown[]) => {
    const response = await request('/api/canvases', 'POST', { name, nodes })
    assert.equal(response.status, 201)
    return (await response.json()) as Canvas
  }
  const first = await create('First', [node('first')])
  const second = await create('Second', [
    node('second'),
    createTestNote(store, {
      title: 'Notes',
      content: 'stay',
      x: 5,
      y: 6,
      width: 300,
      height: 200,
    }),
  ])
  assert.equal(first.nodes[0]!.width, 1082)
  assert.equal(second.nodes[0]!.height, 678)
  const firstPath = `/api/canvases/${first.id}`,
    secondPath = `/api/canvases/${second.id}`
  await request(`${firstPath}/layout`, 'PATCH', {
    nodes: [{ id: terminalId, width: 720, height: 410 }],
  })
  await request(`${secondPath}/layout`, 'PATCH', {
    nodes: [
      { id: terminalId, x: 77, y: 88 },
      { id: second.nodes[1]!.id, width: 360 },
    ],
  })
  // A stale whole-canvas save and a new reference cannot rewrite shared size.
  await request(firstPath, 'PATCH', { name: 'Renamed', nodes: first.nodes })
  const third = await create('Third', [node('third', 1200)])
  assert.equal(third.nodes[0]!.width, 720)
  const state = (await (await request('/api/state')).json()) as SharedState
  assert.deepEqual(state.windowSizes[key], { width: 720, height: 410 })
  for (const canvas of state.canvases) {
    const terminal = canvas.nodes.find((item) => item.type === 'terminal')!
    assert.equal(terminal.width, 720)
    assert.equal(terminal.height, 410)
  }
  const secondView = state.canvases.find((canvas) => canvas.id === second.id)!
  assert.equal(secondView.nodes[0]!.x, 77)
  assert.equal(secondView.nodes[0]!.y, 88)
  assert.equal(secondView.nodes[1]!.width, 360)
  assert.equal(secondView.nodes[1]!.height, 200)
  assert.equal(state.canvases.find((canvas) => canvas.id === first.id)!.nodes[0]!.x, 10)
  await request(`${secondPath}/layout`, 'PATCH', { nodes: [{ id: terminalId, height: 450 }] })
  assert.deepEqual(store.snapshot().windowSizes[key], { width: 720, height: 450 })
  await request(`/api/connections/${connectionId}`, 'DELETE')
  assert.equal(store.snapshot().windowSizes[key], undefined)
})

test('canonical window sizes persist across restarts and missing sizes stay at the shared default', () => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-size-persistence-')),
    path = join(dir, 'state.db')
  let store = new Store(path)
  const connectionId = testConnectionId(),
    runtimeId = testRuntimeId(),
    windowId = 'tab'
  try {
    store.saveConnection({ id: connectionId, name: 'Fixture', transport: 'local' })
    store.saveRuntime({ id: runtimeId, connectionId, name: 'Herdr', runtime: 'herdr' })
    const key = store.directory.register(runtimeId, 'space', windowId, 'Build')
    assert.deepEqual(store.canvases.windowSize(key), { width: 1082, height: 678 })
    for (const [index, width] of [640, 800].entries()) {
      const id = testCanvasId()
      store.canvases.save({
        id,
        name: `Canvas ${index}`,
        nodes: [
          {
            id: store.directory.register(runtimeId, 'space', windowId, 'Build'),
            type: 'terminal',
            x: index * 100,
            y: 0,
            width,
            height: 420,
          },
        ],
      })
    }
    store.close()
    store = new Store(path)
    assert.equal(
      store.snapshot().windowSizes[key],
      undefined,
      'opening a store does not create dimensions from canvas references',
    )
    assert.ok(
      store
        .snapshot()
        .canvases.every(
          (canvas) => canvas.nodes[0]!.width === 1082 && canvas.nodes[0]!.height === 678,
        ),
    )
    store.canvases.setWindowSize(key, { width: 700, height: 420 })
    store.close()
    store = new Store(path)
    assert.deepEqual(store.snapshot().windowSizes[key], { width: 700, height: 420 })
    store.removeRuntime(runtimeId)
    store.removeConnection(connectionId)
    store.close()
    store = new Store(path)
    assert.equal(
      store.snapshot().windowSizes[key],
      undefined,
      "orphan canvas refs recreated a removed connection's size",
    )
    assert.deepEqual(store.canvases.windowSize(key), { width: 1082, height: 678 })
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('normal native geometry derives from the latest shared dimensions and atomically saved font metrics', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-normal-grid-')),
    path = join(dir, 'state.db')
  let store = new Store(path)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  assert.deepEqual(store.canvases.normalTerminalSize('window'), { cols: 150, rows: 40 })
  assert.deepEqual(
    store.canvases.normalTerminalSize('window', 34),
    { cols: 150, rows: 37 },
    'capture toolbar reservation changes rows, never font metrics or columns',
  )
  store.canvases.setWindowSize('window', { width: 802, height: 578 })
  const snapshots: unknown[] = []
  store.on('change', () =>
    snapshots.push({
      settings: store.settings(),
      grid: store.canvases.normalTerminalSize('window'),
    }),
  )
  const settings = {
    ...defaultSettings(),
    contentFont: { stack: [{ family: 'Fixture Mono' }], ligatures: false },
    terminalCell: { width: 8, height: 18 },
    assetVersionLimit: 0,
  }
  store.updateSettings(settings)
  assert.deepEqual(snapshots, [{ settings, grid: { cols: 100, rows: 30 } }])
  // A font change uses current dimensions rather than a browser's stale map.
  store.canvases.setWindowSize('window', { width: 962 })
  store.updateSettings({ ...settings, terminalCell: { width: 9.6, height: 18 } })
  assert.deepEqual(store.canvases.normalTerminalSize('window'), { cols: 100, rows: 30 })
  store.close()
  store = new Store(path)
  assert.deepEqual(store.canvases.normalTerminalSize('window'), { cols: 100, rows: 30 })
  assert.deepEqual(store.canvases.windowSize('window'), { width: 962, height: 578 })
  store.updateSettings(defaultSettings())
  assert.deepEqual(store.canvases.normalTerminalSize('window'), { cols: 133, rows: 33 })
  assert.deepEqual(
    store.snapshot().windowSizes['window'],
    { width: 962, height: 578 },
    'no duplicate stored grid is created',
  )
})

test('only committed terminal dimensions and canonical cell changes invalidate normal geometry', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-geometry-events-')),
    store = new Store(join(dir, 'state.db'))
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const id = testCanvasId(),
    connectionId = testConnectionId(),
    runtimeId = testRuntimeId(),
    windowId = 'tab'
  store.saveConnection({ id: connectionId, name: 'Fixture', transport: 'local' })
  store.saveRuntime({ id: runtimeId, connectionId, name: 'Herdr', runtime: 'herdr' })
  const note = createTestNote(store, { title: 'Note', color: 'blue' })
  const terminalId = store.directory.register(runtimeId, 'space', windowId, 'Build')
  store.canvases.save({
    id,
    name: 'Fixture',
    nodes: [
      {
        id: terminalId,
        type: 'terminal',
        x: 0,
        y: 0,
        width: 1082,
        height: 678,
      },
      note,
    ],
  })
  const flags: boolean[] = [],
    grids: unknown[] = []
  store.on('change', (flag: boolean) => {
    flags.push(flag)
    grids.push(store.canvases.normalTerminalSize(terminalId))
  })
  store.canvases.saveNote({
    ...store.canvases.note(note.id)!,
    content: 'Typing does not fit native terminals',
  })
  store.canvases.applyLayout(id, [
    { id: note.id, width: 400 },
    { id: terminalId, x: 100, y: 200 },
  ])
  const otherId = testCanvasId()
  store.canvases.save({ id: otherId, name: 'Other', nodes: [] })
  store.updateNavigationOrder('canvases', [otherId, id])
  store.canvases.applyLayout(id, [{ id: terminalId, width: 1082, height: 678 }])
  store.updateSettings({
    ...defaultSettings(),
    contentFont: { stack: [{ family: 'Same Metrics Font' }], ligatures: false },
  })
  assert(flags.length >= 5 && flags.every((flag) => flag === false))
  flags.length = 0
  grids.length = 0
  store.canvases.applyLayout(id, [{ id: terminalId, width: 1154 }])
  assert.deepEqual(flags, [true])
  assert.deepEqual(grids, [{ cols: 160, rows: 40 }], 'listeners see committed shared dimensions')
  store.updateSettings({ ...store.settings(), terminalCell: { width: 8, height: 16 } })
  assert.deepEqual(
    flags,
    [true, true],
    'the same font with changed canonical metrics recomputes normal geometry',
  )
  assert.deepEqual(grids[1], { cols: 144, rows: 40 })
  const before = store.snapshot()
  assert.throws(() =>
    store.canvases.applyLayout(id, [
      { id: terminalId, width: 1300, expected: { width: 999, height: 599 } },
    ]),
  )
  assert.deepEqual(store.snapshot(), before)
  assert.deepEqual(flags, [true, true], 'rolled-back layout edits emit no geometry event')
})

test('a held terminal keeps its size in a layout batch while other cards are saved', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-held-layout-')),
    store = new Store(join(dir, 'state.db'))
  const app = testApp(store)
  store.access.addSession('test')
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const request = (path: string, method = 'GET', body?: unknown) =>
    app.request(`http://localhost${path}`, {
      method,
      headers: {
        Host: 'localhost',
        Authorization: 'Bearer test',
        'Content-Type': 'application/json',
        'Canvas-Write': `test.${++writes}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const connectionId = testConnectionId(),
    runtimeId = testRuntimeId()
  store.saveConnection({ id: connectionId, name: 'Connection', transport: 'local' })
  store.saveRuntime({ id: runtimeId, connectionId, name: 'Herdr', runtime: 'herdr' })
  const terminalId = store.directory.register(runtimeId, 'space', 'window', 'Build')
  const created = await request('/api/canvases', 'POST', {
    name: 'Held',
    nodes: [
      { id: terminalId, type: 'terminal', x: 10, y: 20, width: 900, height: 600 },
      createTestNote(store, {
        title: 'Notes',
        content: 'stay',
        x: 0,
        y: 0,
        width: 300,
        height: 200,
      }),
    ],
  })
  assert.equal(created.status, 201)
  const canvas = (await created.json()) as Canvas
  const note = canvas.nodes.find((node) => node.type === 'note')!
  const initial = store.canvases.windowSize(terminalId)
  const session = store.automation.start('Agent', connectionId, undefined, undefined, '')
  store.automation.take(session, { terminalId, connection: 'Connection', window: 'window' }, false)
  // A resize of the held terminal and a move of another card arrive as one batch.
  const saved = await request(`/api/canvases/${canvas.id}/layout`, 'PATCH', {
    nodes: [
      { id: terminalId, width: 700, height: 400, expected: { width: 999, height: 599 } },
      { id: note.id, x: 80, y: 90 },
    ],
  })
  assert.equal(saved.status, 200)
  const answer = ((await saved.json()) as { stored: Canvas }).stored
  assert.deepEqual(store.canvases.windowSize(terminalId), initial, 'the held size is unchanged')
  assert.equal(answer.nodes.find((node) => node.id === terminalId)!.width, initial.width)
  assert.equal(answer.nodes.find((node) => node.id === note.id)!.x, 80)
  assert.equal(answer.nodes.find((node) => node.id === note.id)!.y, 90)
  // Only the held size is ignored: the terminal may still move, and after release it resizes.
  const moved = await request(`/api/canvases/${canvas.id}/layout`, 'PATCH', {
    nodes: [{ id: terminalId, x: 50, width: 710, height: 410 }],
  })
  assert.equal(moved.status, 200)
  assert.equal(store.canvases.get(canvas.id)!.nodes.find((node) => node.id === terminalId)!.x, 50)
  assert.deepEqual(store.canvases.windowSize(terminalId), initial)
  store.automation.release({ terminalId }, 'release')
  const released = await request(`/api/canvases/${canvas.id}/layout`, 'PATCH', {
    nodes: [{ id: terminalId, width: 710, height: 410 }],
  })
  assert.equal(released.status, 200)
  assert.deepEqual(store.canvases.windowSize(terminalId), { width: 710, height: 410 })
})
