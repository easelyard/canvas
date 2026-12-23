import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Canvas, NoteNode } from './model.ts'
import { Store } from './state.ts'
import { AssetStore } from './assets.ts'
import { createApp } from './app.ts'
import type { TerminalManager } from './terminals.ts'
import { testCanvasId } from './test-ids.ts'

/** Ordered writes carry their page and sequence number. */
let writes = 0
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'canvas-shared-cards-')),
    store = new Store(join(directory, 'canvas.db'))
  const assets = new AssetStore(directory, store)
  const app = createApp(
    store,
    { username: 'fixture', passwordHash: 'unused' },
    {} as TerminalManager,
    { assets },
  )
  store.access.addSession('fixture')
  const request = (path: string, method = 'GET', body?: unknown) =>
    app.request(`http://localhost${path}`, {
      method,
      headers: {
        Authorization: 'Bearer fixture',
        'Content-Type': 'application/json',
        'Canvas-Write': `test.${++writes}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const a = store.put<Canvas>('canvas', { id: testCanvasId(), name: 'A', nodes: [] })
  const b = store.put<Canvas>('canvas', { id: testCanvasId(), name: 'B', nodes: [] })
  t.after(async () => {
    await assets.close()
    store.close()
    await rm(directory, { recursive: true, force: true })
  })
  return { directory, store, assets, app, request, a, b }
}
function noteIn(store: Store, canvasId: string, nodeId: string): NoteNode {
  const note = store
    .canvasView(store.get<Canvas>('canvas', canvasId)!)
    .nodes.find((node) => node.id === nodeId)
  assert(note?.type === 'note')
  return note
}

test('note references share content in one published transaction while layout and minimization stay local', async (t) => {
  const f = await fixture(t)
  const creation = await f.request(`/api/canvases/${f.a.id}/notes`, 'POST', {
    title: 'Shared',
    content: 'Initial',
    color: 'blue',
    x: 10,
    y: 20,
  })
  const note = ((await creation.json()) as Canvas).nodes.find((node) => node.type === 'note')!
  const share = `/api/canvases/${f.b.id}/references`,
    payload = { sourceCanvasId: f.a.id, nodeId: note.id, x: 400, y: 500 }
  const revision = f.store.revision
  assert.equal((await f.request(share, 'POST', payload)).status, 201)
  assert.equal(f.store.revision, revision + 1)
  assert.equal((await f.request(share, 'POST', { ...payload, x: -50 })).status, 200)
  assert.equal(f.store.revision, revision + 1, 'duplicate reference is a no-op')
  assert.equal(noteIn(f.store, f.b.id, note.id).x, 400)
  await f.request(`/api/canvases/${f.b.id}/layout`, 'PATCH', {
    nodes: [{ id: note.id, width: 720, height: 500 }],
  })
  const staleA = f.store.get<Canvas>('canvas', f.a.id)!,
    staleB = f.store.get<Canvas>('canvas', f.b.id)!
  const snapshots: string[][] = []
  const inspect = () =>
    snapshots.push([f.a.id, f.b.id].map((id) => noteIn(f.store, id, note.id).content))
  f.store.on('change', inspect)
  assert.equal(
    (
      await f.request(`/api/notes/${note.id}`, 'PATCH', {
        title: 'Latest',
        base: 'Initial',
        content: 'Both browsers',
        color: 'green',
      })
    ).status,
    200,
  )
  f.store.off('change', inspect)
  assert.deepEqual(
    snapshots,
    [['Both browsers', 'Both browsers']],
    'only the complete multi-canvas snapshot is published',
  )
  for (const id of [f.a.id, f.b.id]) {
    const current = noteIn(f.store, id, note.id)
    assert.equal(current.title, 'Latest')
    assert.equal(current.color, 'green')
    assert.equal(current.content, 'Both browsers')
  }
  assert.equal(noteIn(f.store, f.a.id, note.id).width, 320)
  assert.equal(noteIn(f.store, f.b.id, note.id).width, 720)
  for (const stale of [staleA, staleB])
    assert.equal(
      (
        await f.request(`/api/canvases/${stale.id}`, 'PATCH', {
          ...stale,
          name: 'Rename with old body',
        })
      ).status,
      400,
      'a canvas body cannot be written back whole',
    )
  assert.equal(noteIn(f.store, f.a.id, note.id).content, 'Both browsers')
  await f.request(`/api/notes/${note.id}`, 'PATCH', {
    base: 'Both browsers',
    content: 'Edited from B',
  })
  assert.equal(noteIn(f.store, f.a.id, note.id).content, 'Edited from B')
  await f.request(`/api/canvases/${f.a.id}`, 'DELETE')
  assert.equal(
    noteIn(f.store, f.b.id, note.id).content,
    'Edited from B',
    'deleting the originating canvas retains its other reference',
  )
})

test('reference creation validates its connection, destination and type before making any change', async (t) => {
  const f = await fixture(t),
    revision = f.store.revision
  const payload = { sourceCanvasId: f.a.id, nodeId: 'absent' }
  assert.equal((await f.request(`/api/canvases/${f.b.id}/references`, 'POST', payload)).status, 404)
  assert.equal(
    (await f.request(`/api/canvases/${testCanvasId()}/references`, 'POST', payload)).status,
    404,
  )
  assert.equal(
    (
      await f.request(`/api/canvases/${f.b.id}/references`, 'POST', {
        ...payload,
        sourceCanvasId: testCanvasId(),
      })
    ).status,
    404,
  )
  assert.equal((await f.request('/api/canvases/overview/references', 'POST', payload)).status, 403)
  assert.equal(
    (
      await f.request(`/api/canvases/${f.b.id}/references`, 'POST', {
        ...payload,
        sourceCanvasId: 'overview',
      })
    ).status,
    403,
  )
  assert.equal(
    (
      await f.app.request(`http://localhost/api/canvases/${f.b.id}/references`, {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    ).status,
    401,
  )
  assert.equal(f.store.revision, revision)
  assert.equal(f.store.get<Canvas>('canvas', f.b.id)!.nodes.length, 0)
})

test('a standalone note survives removing its last card until explicitly deleted', async (t) => {
  const f = await fixture(t)
  const note = (await (
    await f.request('/api/notes', 'POST', { content: 'keep' })
  ).json()) as NoteNode
  const path = '/api/notes/' + note.id
  assert.equal(f.store.snapshot().unplacedNotes[0]?.content, 'keep')
  const { id, type, x, y, width, height } = note
  const card = { id, type, x, y, width, height }
  const add = () => f.request('/api/canvases/' + f.a.id + '/nodes', 'POST', { nodes: [card] })
  assert.throws(() => f.store.put('canvas', { ...f.a, nodes: [note] }))
  assert.equal(
    (await f.request('/api/canvases', 'POST', { name: 'Double', nodes: [card, card] })).status,
    400,
  )
  assert.equal((await add()).status, 200)
  assert.equal(f.store.snapshot().unplacedNotes.length, 0)
  await f.request(path, 'PATCH', { base: 'keep', content: 'changed' })
  assert.equal(noteIn(f.store, f.a.id, note.id).content, 'changed')
  assert.deepEqual(f.store.get<Canvas>('canvas', f.a.id)!.nodes, [card])
  const removed = f.store.removeCard(f.a.id, note.id, 'fixture')!
  assert.equal(f.store.snapshot().unplacedNotes[0]?.content, 'changed')
  assert.equal((await add()).status, 200)
  assert.equal((await f.request(path, 'DELETE')).status, 200)
  assert.deepEqual(f.store.get<Canvas>('canvas', f.a.id)!.nodes, [])
  assert.equal((await add()).status, 400)
  assert.equal(f.store.snapshot().unplacedNotes.length, 0)
  assert.equal(f.store.restoreCard(f.a.id, removed.undo!.token, 'fixture'), undefined)
})
