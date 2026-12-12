import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AssetStore } from './assets.ts'
import { Store, type Canvas, type NoteNode, type NoteNodeView } from './state.ts'
import { createApp } from './app.ts'
import { receiveFile } from './canvas-files.ts'
import { CARD_REMOVAL_UNDO_MS } from '../shared/card-removal.ts'
import type { TerminalManager } from './terminals.ts'
import { blobUrl, storedBlobs } from './test-blobs.ts'
import { testCanvasId } from './test-ids.ts'

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-note-assets-')),
    store = new Store(join(root, 'canvas.db'))
  const assets = new AssetStore(root, store)
  store.addSession('fixture')
  const note: NoteNode = {
    id: randomUUID(),
    type: 'note',
    title: '',
    content: 'Draft',
    color: 'blue',
    x: 0,
    y: 0,
    width: 320,
    height: 240,
  }
  const canvas = store.put<Canvas>('canvas', { id: testCanvasId(), name: 'A', nodes: [note] })
  const app = createApp(
    store,
    { username: 'fixture', passwordHash: 'unused' },
    {} as TerminalManager,
    { assets },
  )
  t.after(async () => {
    await assets.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  const upload = async (noteId = note.id, canvasId = canvas.id) =>
    app.request(
      `http://canvas.test/api/canvases/${canvasId}/notes/${noteId}/files?filename=photo.png&size=3`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/octet-stream' },
        body: 'abc',
      },
    )
  return { root, store, assets, canvas, note, app, upload }
}

test('upload associates an asset with a shared note without replacing its current text or creating file cards', async (t) => {
  const f = await fixture(t)
  const peer = f.store.put<Canvas>('canvas', { id: testCanvasId(), name: 'B', nodes: [] })
  f.store.addNodeReference(f.canvas.id, f.note.id, peer.id, { x: 50, y: 70 })
  f.store.updateNote(f.canvas.id, f.note.id, { content: 'Typing while uploading' })
  const response = await f.upload()
  assert.equal(response.status, 201)
  const asset = await response.json()
  for (const id of [f.canvas.id, peer.id]) {
    const canvas = f.store.get<Canvas>('canvas', id)!
    assert.equal(canvas.nodes.length, 1)
    assert.equal((canvas.nodes[0] as NoteNode).content, 'Typing while uploading')
    const view = f.store.canvasView(canvas).nodes[0] as NoteNodeView
    assert.equal(view.attachments?.[0]?.id, asset.id)
    assert.equal(f.store.attachmentForCanvas(asset.id, id)?.id, asset.id)
  }
  assert.equal(
    (
      await f.app.request(`http://canvas.test${blobUrl(asset)}`, {
        headers: { Authorization: 'Bearer fixture' },
      })
    ).status,
    200,
  )
  assert.equal((await f.upload(randomUUID())).status, 404)
  assert.equal(f.store.attachmentIds().length, 1)
})

test('removing capsules keeps bytes for editor undo; shared and removed-card references retain note assets', async (t) => {
  const f = await fixture(t),
    response = await f.upload(),
    asset = await response.json()
  f.store.updateNote(f.canvas.id, f.note.id, { content: '' })
  assert(f.store.attachmentReferenced(asset.id), 'capsule content is not asset ownership')
  const peer = f.store.put<Canvas>('canvas', { id: testCanvasId(), name: 'B', nodes: [] })
  f.store.addNodeReference(f.canvas.id, f.note.id, peer.id, { x: 0, y: 0 })
  f.store.remove('canvas', f.canvas.id)
  assert(f.store.attachmentReferenced(asset.id))
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const removed = f.store.removeCard(peer.id, f.note.id, 'fixture')!
  assert(f.store.attachmentReferenced(asset.id), 'last card remains recoverable during undo grace')
  assert(f.store.restoreCard(peer.id, removed.undo!.token, 'fixture'))
  t.mock.timers.tick(CARD_REMOVAL_UNDO_MS + 1)
  assert(f.store.attachmentReferenced(asset.id), 'restored card owns the asset')
  f.store.removeCard(peer.id, f.note.id, 'fixture')
  t.mock.timers.tick(CARD_REMOVAL_UNDO_MS + 1)
  assert.equal(f.store.attachmentReferenced(asset.id), false)
  assert(f.store.removeAttachmentIfUnreferenced(asset.id))
  assert.deepEqual(f.store.noteAttachments(f.note.id), [], 'association is removed with its asset')
})

test('deleting the note or revoking its session aborts an in-flight attachment and discards partial bytes', async (t) => {
  for (const reason of ['note', 'session'] as const)
    await t.test(reason, async (t) => {
      const f = await fixture(t)
      let ready!: () => void
      const reading = new Promise<void>((resolve) => {
        ready = resolve
      })
      const stream = new ReadableStream<Uint8Array>({
        pull() {
          ready()
        },
      })
      const request = new Request('http://canvas.test/file', {
        method: 'POST',
        body: stream,
        duplex: 'half',
      } as RequestInit)
      const pending = receiveFile(
        f.store,
        f.assets,
        { filename: 'partial.png', size: 9 },
        { canvasId: f.canvas.id, noteId: f.note.id },
        () => f.store.hasNote(f.canvas.id, f.note.id),
        request,
        'fixture',
      )
      await reading
      if (reason === 'note') f.store.removeCard(f.canvas.id, f.note.id, 'fixture')
      else f.store.removeSession('fixture')
      await assert.rejects(pending)
      assert.deepEqual(f.store.attachmentIds(), [])
      assert.deepEqual(await storedBlobs(f.root), [])
    })
})

test('references share existing bytes across notes and preserve them until the last owner leaves', async (t) => {
  const f = await fixture(t),
    asset = await (await f.upload()).json()
  const peer: NoteNode = { ...f.note, id: randomUUID(), content: 'Second note' }
  const canvas = f.store.put<Canvas>('canvas', { id: testCanvasId(), name: 'B', nodes: [peer] })
  const refs = (count: number) =>
    f.app.request(`http://canvas.test/api/canvases/${canvas.id}/notes/${peer.id}/file-references`, {
      method: 'POST',
      headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        files: Array(count).fill({ hash: asset.hash, filename: 'linked.png' }),
      }),
    })
  let changes = 0
  const changed = () => {
    changes++
  }
  f.store.on('change', changed)
  t.after(() => f.store.off('change', changed))
  const linked = await refs(2)
  assert.equal(linked.status, 200)
  const [first, second] = (await linked.json()) as Array<{
    id: string
    hash: string
    filename: string
  }>
  assert.deepEqual([first!.hash, first!.filename], [asset.hash, 'linked.png'])
  assert.notEqual(first!.id, second!.id, 'each pasted capsule is its own attachment')
  assert.equal(changes, 1, 'one paste is one change')
  assert.equal(f.store.attachmentIds().length, 3)
  assert.deepEqual(await storedBlobs(f.root), [asset.hash], 'all of them share one stored copy')
  assert.equal(
    (f.store.get<Canvas>('canvas', canvas.id)!.nodes[0] as NoteNode).content,
    'Second note',
  )
  f.store.remove('canvas', f.canvas.id)
  assert(!f.store.attachmentReferenced(asset.id))
  assert(f.store.attachmentReferenced(first!.id), 'the receiving note owns the same bytes')
  assert.equal(
    (
      await f.app.request(`http://canvas.test${blobUrl(asset)}`, {
        headers: { Authorization: 'Bearer fixture' },
      })
    ).status,
    200,
  )
  f.store.updateNote(canvas.id, peer.id, { content: '' })
  assert(f.store.attachmentReferenced(first!.id), 'deleting a capsule keeps editor undo available')
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const removed = f.store.removeCard(canvas.id, peer.id, 'fixture')!
  assert(f.store.attachmentReferenced(first!.id))
  assert(f.store.restoreCard(canvas.id, removed.undo!.token, 'fixture'))
  f.store.removeCard(canvas.id, peer.id, 'fixture')
  t.mock.timers.tick(CARD_REMOVAL_UNDO_MS + 1)
  assert.equal(f.store.attachmentReferenced(first!.id), false)
})

test('note references require authentication and validate the whole destination batch before linking', async (t) => {
  const f = await fixture(t),
    asset = await (await f.upload()).json()
  const peer: NoteNode = { ...f.note, id: randomUUID() }
  const canvas = f.store.put<Canvas>('canvas', { id: testCanvasId(), name: 'B', nodes: [peer] })
  const request = (body: unknown, token = 'fixture', node = peer.id) =>
    f.app.request(`http://canvas.test/api/canvases/${canvas.id}/notes/${node}/file-references`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const file = { hash: asset.hash, filename: 'linked.png' }
  assert.equal((await request({ files: [file] }, 'expired')).status, 401)
  assert.equal((await request({ files: [file] }, 'fixture', randomUUID())).status, 404)
  assert.equal(
    (await request({ files: [file, { hash: 'ab'.repeat(32), filename: 'gone.png' }] })).status,
    404,
    'content this server does not store links nothing',
  )
  for (const body of [
    { files: [] },
    { files: Array(65).fill(file) },
    { files: [{ hash: '../file', filename: 'x' }] },
    { files: [{ ...file, filename: '../x' }] },
    { files: [file], path: '/unrelated' },
  ])
    assert.equal((await request(body)).status, 400)
  assert.deepEqual(
    f.store.noteAttachments(peer.id),
    [],
    'invalid batches leave no partial ownership',
  )
  assert.equal(f.store.attachmentIds().length, 1)
})
