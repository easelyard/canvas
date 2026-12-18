import { createTestNote } from './test-note.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, type Canvas, type CanvasNode } from './state.ts'
import { AssetStore } from './assets.ts'
import { createApp } from './app.ts'
import type { TerminalManager } from './terminals.ts'
import { CARD_REMOVAL_UNDO_MS, type CardRemovalResponse } from '../shared/card-removal.ts'
import { testCanvasId } from './test-ids.ts'
import { createTestConnection, createTestRuntime } from './test-runtime.ts'

const note = (store: Store) =>
  createTestNote(store, {
    title: 'Draft',
    content: 'Original',
    color: 'blue',
    x: -40.25,
    y: 80,
    width: 350.5,
    height: 240.25,
  })
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-remove-')),
    store = new Store(join(root, 'canvas.db')),
    assets = new AssetStore(root, store)
  store.addSession('first')
  store.addSession('other')
  const connection = createTestConnection(store, { name: 'Native' })
  const runtime = createTestRuntime(store, connection)
  const terminal: CanvasNode = {
    id: store.terminalId(runtime.id, 'window'),
    type: 'terminal',
    runtimeId: runtime.id,
    spaceId: 'space',
    windowId: 'window',
    x: 400.5,
    y: -10,
    width: 480,
    height: 320,
  }
  const draft = note(store)
  const canvas = store.put<Canvas>('canvas', {
    id: testCanvasId(),
    name: 'Canvas',
    nodes: [draft, terminal],
  })
  const app = createApp(
    store,
    { username: 'fixture', passwordHash: 'unused' },
    {} as TerminalManager,
    { assets },
  )
  const request = (path: string, method = 'POST', body: unknown = {}, session = 'first') =>
    app.request(`http://localhost${path}`, {
      method,
      headers: { Authorization: `Bearer ${session}`, 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body),
    })
  const remove = async (id: string, canvasId = canvas.id) => {
    const response = await request(`/api/canvases/${canvasId}/nodes/${id}`, 'DELETE')
    assert.equal(response.status, 200)
    return (await response.json()) as CardRemovalResponse<Canvas>
  }
  const undo = (token: string, canvasId = canvas.id, session = 'first') =>
    request(`/api/canvases/${canvasId}/removals/${token}/undo`, 'POST', {}, session)
  const current = () => store.get<Canvas>('canvas', canvas.id)!
  t.after(async () => {
    await assets.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  return {
    root,
    store,
    assets,
    connection,
    runtime,
    canvas,
    draft,
    terminal,
    request,
    remove,
    undo,
    current,
  }
}

test('remove is immediate and undo restores only its reference, geometry and current shared state', async (t) => {
  const f = await fixture(t),
    original = f.current().nodes[0]!
  const first = await f.remove(original.id)
  assert.equal(first.lastReference, true)
  assert(first.undo && first.undo.remainingMs > 0 && first.undo.remainingMs <= CARD_REMOVAL_UNDO_MS)
  assert.equal(first.canvas.nodes.length, 1)
  assert.equal(f.current().nodes.length, 1)
  assert.equal((await f.undo(first.undo.token, f.canvas.id, 'other')).status, 404)
  assert.equal((await f.undo(first.undo.token, randomUUID())).status, 404)
  f.store.put('canvas', {
    ...f.current(),
    name: 'Renamed elsewhere',
    nodes: [...f.current().nodes.map((node) => ({ ...node, x: 900 })), note(f.store)],
  })
  assert.equal((await f.undo(first.undo.token)).status, 200)
  assert.deepEqual(
    f.current().nodes.find((node) => node.id === original.id),
    original,
  )
  assert.equal(f.current().name, 'Renamed elsewhere')
  assert.equal(f.current().nodes.find((node) => node.id === f.terminal.id)!.x, 900)
  const revision = f.store.revision
  assert.equal((await f.undo(first.undo.token)).status, 200)
  assert.equal(f.store.revision, revision)
  const second = await f.remove(original.id)
  assert.notEqual(second.undo!.token, first.undo.token)
  await f.undo(first.undo.token)
  assert(
    !f.current().nodes.some((node) => node.id === original.id),
    'old successful undo cannot cancel a later removal',
  )
  assert.equal((await f.undo(second.undo!.token)).status, 200)
  const missing = await f.remove('missing')
  assert.equal(missing.undo, null)
  assert.equal(missing.lastReference, false)
  assert.equal(
    (await f.remove(f.terminal.id)).lastReference,
    false,
    'removing a terminal reference does not delete its native window',
  )
  assert.equal((await f.request('/api/canvases/overview/nodes/note', 'DELETE')).status, 403)
  assert.equal(
    (await f.request(`/api/canvases/${f.canvas.id}/nodes/note`, 'DELETE', {}, 'missing')).status,
    401,
  )
})

test('multiple note removals keep the newest shared content even after the final reference is gone', async (t) => {
  const f = await fixture(t),
    peer = f.store.put<Canvas>('canvas', {
      id: testCanvasId(),
      name: 'Peer',
      nodes: [f.canvas.nodes[0]!],
    })
  const first = await f.remove(f.draft.id)
  assert.equal(first.lastReference, false)
  f.store.put('note', { id: f.draft.id, title: 'Latest', content: 'Peer edit', color: 'green' })
  const last = await f.remove(f.draft.id, peer.id)
  assert.equal(last.lastReference, true, 'a pending Undo is not an active reference')
  assert.equal((await f.undo(first.undo!.token)).status, 200)
  const restored = f.store.canvasView(f.current()).nodes.find((node) => node.type === 'note')!
  assert.equal(restored.content, 'Peer edit')
  assert.equal(restored.title, 'Latest')
  assert.equal(restored.color, 'green')
  assert.equal(restored.width, f.canvas.nodes[0]!.width)
  assert.equal((await f.undo(last.undo!.token, peer.id)).status, 200)
  assert.equal(
    f.store
      .canvasView(f.store.get<Canvas>('canvas', peer.id)!)
      .nodes.find((node) => node.type === 'note')!.content,
    'Peer edit',
  )
})

test('deleted canvas, connection, replaced endpoint, native close and revoked session cannot resurrect references', async (t) => {
  for (const mutation of [
    'canvas',
    'connection',
    'endpoint',
    'native-close',
    'lost',
    'session',
    'other-sessions',
  ] as const)
    await t.test(mutation, async (t) => {
      const f = await fixture(t),
        result = await f.remove(f.terminal.id)
      if (mutation === 'canvas') {
        f.store.remove('canvas', f.canvas.id)
        f.store.put('canvas', { ...f.canvas, nodes: [] })
      }
      if (mutation === 'connection') {
        f.store.remove('connection', f.connection.id)
        f.store.put('connection', f.connection)
      }
      if (mutation === 'endpoint')
        f.store.put('connection', { ...f.connection, transport: 'ssh', target: 'other-host' })
      if (mutation === 'lost') f.store.automation.loseRuntime(f.runtime.id)
      if (mutation === 'native-close')
        f.store.removeWindowReferences(f.store.requireRuntime(f.runtime.id).runtime, [
          f.terminal.type === 'terminal' ? f.terminal.windowId : '',
        ])
      if (mutation === 'session') {
        f.store.removeSession('first')
        f.store.addSession('first')
      }
      if (mutation === 'other-sessions') {
        f.store.removeOtherSessions('other')
        f.store.addSession('first')
      }
      assert.equal((await f.undo(result.undo!.token)).status, 404)
      assert(!f.current().nodes.some((node) => node.id === f.terminal.id))
    })
})

test('failed removal/restore writes remain retryable without partial reference changes', async (t) => {
  const f = await fixture(t)
  f.store.db.exec(
    `CREATE TRIGGER refuse_remove BEFORE UPDATE ON documents WHEN OLD.kind='canvas' AND OLD.id='${f.canvas.id}' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`,
  )
  assert.throws(() => f.store.removeCard(f.canvas.id, f.draft.id, 'first'), /fixture failure/)
  assert(f.current().nodes.some((node) => node.id === f.draft.id))
  f.store.db.exec('DROP TRIGGER refuse_remove')
  const result = await f.remove(f.draft.id)
  f.store.db.exec(
    `CREATE TRIGGER refuse_restore BEFORE UPDATE ON documents WHEN OLD.kind='canvas' AND OLD.id='${f.canvas.id}' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`,
  )
  assert.equal((await f.undo(result.undo!.token)).status, 400)
  assert(!f.current().nodes.some((node) => node.id === f.draft.id))
  f.store.db.exec('DROP TRIGGER refuse_restore')
  assert.equal((await f.undo(result.undo!.token)).status, 200)
})
