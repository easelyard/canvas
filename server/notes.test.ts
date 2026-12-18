import { createTestNote } from './test-note.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from './app.ts'
import { Store, type Canvas, type CanvasView } from './state.ts'
import type { TerminalManager } from './terminals.ts'
import { createTestRuntime, createTestConnection } from './test-runtime.ts'
import { testCanvasId } from './test-ids.ts'

/** Ordered writes carry their page and sequence number. */
let writes = 0
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-notes-'))
  const store = new Store(join(dir, 'canvas.db'))
  const app = createApp(store, { username: 'fixture', passwordHash: 'unused' }, {
    closeAll: async () => {},
    notifications: { subscribe: () => ({ [Symbol.dispose]() {} }) },
  } as unknown as TerminalManager)
  store.addSession('test')
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const headers = () => ({
    Host: 'localhost',
    Authorization: 'Bearer test',
    'Content-Type': 'application/json',
    'Canvas-Write': `test.${++writes}`,
  })
  const request = (path: string, method = 'GET', body?: unknown) =>
    app.request(`http://localhost${path}`, {
      method,
      headers: headers(),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  function delayed(path: string, method: string, value: unknown) {
    let release!: () => void
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        release = () => {
          controller.enqueue(new TextEncoder().encode(JSON.stringify(value)))
          controller.close()
        }
      },
    })
    const result = app.request(`http://localhost${path}`, {
      method,
      headers: headers(),
      body,
      duplex: 'half',
    } as RequestInit)
    return { result, release }
  }
  const runtimeId = createTestRuntime(store, createTestConnection(store)).id
  const terminal = {
    id: store.terminalId(runtimeId, 'window'),
    type: 'terminal' as const,
    runtimeId,
    spaceId: 'space',
    windowId: 'window',
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  }
  return { store, request, delayed, app, terminal }
}
const findNote = (canvas: CanvasView, id: string) =>
  canvas.nodes.filter((node) => node.type === 'note').find((node) => node.id === id)!

test('notes persist alongside terminal nodes with validated editable fields', async (t) => {
  const f = fixture(t)
  const created = await f.request('/api/canvases', 'POST', { name: 'Ideas', nodes: [f.terminal] })
  assert.equal(created.status, 201)
  const canvas = (await created.json()) as Canvas
  const path = `/api/canvases/${canvas.id}`
  const stale = { ...f.terminal, id: 'cvt_000000000000' }
  assert.equal((await f.request(path + '/nodes', 'POST', { nodes: [stale] })).status, 409)
  const response = await f.request(`${path}/notes`, 'POST', {
    title: 'Ship',
    content: 'first',
    color: 'blue',
  })
  assert.equal(response.status, 201)
  const noteCanvas = (await response.json()) as CanvasView
  const added = noteCanvas.nodes.find((node) => node.type === 'note')!
  assert.equal(added.width, 320)
  assert.equal(noteCanvas.nodes[0]?.type, 'terminal')
  assert.equal(
    (await f.request(`/api/notes/${added.id}`, 'PATCH', { base: 'first', content: 'second' }))
      .status,
    200,
  )
  const stored = f.store.canvasView(f.store.get<Canvas>('canvas', canvas.id)!)
  assert.equal(findNote(stored, added.id).title, 'Ship')
  assert.equal(findNote(stored, added.id).content, 'second')
  assert.equal(
    (await f.request(`/api/notes/${added.id}`, 'PATCH', { color: 'invalid' })).status,
    400,
  )
  assert.equal((await f.request(`/api/notes/${added.id}`, 'PATCH', { x: 50 })).status, 400)
  assert.equal(
    (await f.request('/api/notes/terminal', 'PATCH', { base: '', content: 'bad' })).status,
    404,
  )
  assert.equal((await f.request(`${path}`, 'PATCH', { snapToGrid: true })).status, 200)
  assert.equal(f.store.get<Canvas>('canvas', canvas.id)!.snapToGrid, true)
})

test('canvas nodes require a supported type and matching resource id', async (t) => {
  const f = fixture(t),
    { type: _type, ...untyped } = f.terminal
  const note = createTestNote(f.store)
  for (const node of [
    untyped,
    { ...untyped, type: 'unknown' },
    { ...f.terminal, id: note.id },
    { ...note, id: f.terminal.id },
  ]) {
    const response = await f.request('/api/canvases', 'POST', { name: 'Invalid', nodes: [node] })
    assert.equal(response.status, 400)
  }
  assert.equal(f.store.list<Canvas>('canvas').length, 0)
})

test('note creation and edits require authentication and overview remains immutable', async (t) => {
  const f = fixture(t)
  assert.equal(
    (
      await f.app.request('http://localhost/api/canvases/overview/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
    ).status,
    401,
  )
  for (const [path, method, body] of [
    ['notes', 'POST', {}],
    ['nodes/note', 'DELETE', undefined],
    ['layout', 'PATCH', { nodes: [] }],
  ] as const)
    assert.equal((await f.request(`/api/canvases/overview/${path}`, method, body)).status, 403)
  assert.equal(f.store.get<Canvas>('canvas', 'overview')!.nodes.length, 0)
})

test('delayed note edits merge against current layout and cannot resurrect removed nodes', async (t) => {
  const f = fixture(t)
  const note = createTestNote(f.store, { content: 'A' })
  const canvas = f.store.put<Canvas>('canvas', {
    id: testCanvasId(),
    name: 'Shared',
    nodes: [note, f.terminal],
  })
  const path = `/api/canvases/${canvas.id}`
  const notePath = `/api/notes/${note.id}`
  const edit = f.delayed(notePath, 'PATCH', { base: 'A', content: 'B' })
  await f.request(`${path}/layout`, 'PATCH', {
    nodes: [
      { id: f.terminal.id, x: 90 },
      { id: note.id, width: 480 },
    ],
  })
  await f.request(path, 'PATCH', { name: 'Renamed' })
  edit.release()
  assert.equal((await edit.result).status, 200)
  const saved = f.store.canvasView(f.store.get<Canvas>('canvas', canvas.id)!)
  assert.equal(saved.name, 'Renamed')
  assert.equal(saved.nodes.find((n) => n.id === f.terminal.id)?.x, 90)
  assert.equal(findNote(saved, note.id).width, 480)
  assert.equal(findNote(saved, note.id).content, 'B')
  const late = f.delayed(notePath, 'PATCH', { base: 'B', content: 'Resurrect' })
  await f.request(notePath, 'DELETE')
  late.release()
  assert.equal((await late.result).status, 404)
  assert.equal(f.store.get<Canvas>('canvas', canvas.id)!.nodes.length, 1)
  const create = f.delayed(`${path}/notes`, 'POST', { title: 'Delayed' })
  await f.request(path, 'DELETE')
  create.release()
  assert.equal((await create.result).status, 404)
})

test('multiple notes do not deduplicate as windows and content changes publish live snapshots', async (t) => {
  const f = fixture(t)
  const note = createTestNote(f.store)
  const canvas = f.store.put<Canvas>('canvas', {
    id: testCanvasId(),
    name: 'Shared',
    nodes: [note],
  })
  const path = `/api/canvases/${canvas.id}`
  const other = createTestNote(f.store)
  const events = await f.request('/api/events'),
    reader = events.body!.getReader()
  t.after(() => reader.cancel())
  await reader.read()
  await f.request(`${path}/nodes`, 'POST', { nodes: [other, f.terminal] })
  assert.equal(f.store.get<Canvas>('canvas', canvas.id)!.nodes.length, 3)
  await reader.read()
  await f.request(`/api/notes/${note.id}`, 'PATCH', { base: '', content: 'Synced' })
  const payload = new TextDecoder().decode((await reader.read()).value)
  assert.match(payload, /Synced/)
  await f.request(`/api/notes/${other.id}`, 'PATCH', { color: 'green' })
  assert.equal(f.store.note(note.id)?.content, 'Synced')
})
