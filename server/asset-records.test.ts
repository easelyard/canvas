import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AssetStore } from './assets.ts'
import { createApp } from './app.ts'
import { Store, type Canvas, type Connection, type Runtime } from './state.ts'
import { MAX_CANVAS_ITEMS } from '../shared/system-canvases.ts'
import type { TerminalManager } from './terminals.ts'
import { AssetConflict, assetNameSchema, UNDO_MS } from './asset-records.ts'
import { DatabaseSync } from 'node:sqlite'
import type { AssetView } from '../shared/assets.ts'
import type { CanvasNotification } from '../shared/notification.ts'
import { blobFile, storedBlobs } from './test-blobs.ts'
import { testCanvasId, testRuntimeId, testConnectionId } from './test-ids.ts'

const upload = { kind: 'upload' } as const,
  cli = { kind: 'cli' } as const

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-asset-records-'))
  const store = new Store(join(root, 'canvas.db')),
    files = new AssetStore(root, store)
  const connection = store.put<Connection>('connection', {
    id: testConnectionId(),
    name: 'Fixture',
    transport: 'local',
  })
  const runtime = store.put<Runtime>('runtime', {
    id: testRuntimeId(),
    connectionId: connection.id,
    name: 'herdr',
    runtime: 'herdr',
  })
  const canvas = store.put<Canvas>('canvas', { id: testCanvasId(), name: 'One', nodes: [] })
  const app = createApp(
    store,
    { username: 'fixture', passwordHash: 'unused' },
    {
      notifications: { subscribe: () => ({ [Symbol.dispose]() {} }) },
    } as unknown as TerminalManager,
    { assets: files },
  )
  store.addSession('owner')
  t.after(async () => {
    await files.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  const blob = async (text: string) => {
    async function* chunks() {
      yield Buffer.from(text)
    }
    return (await files.receive(chunks(), Buffer.byteLength(text))).hash
  }
  const request = (path: string, method = 'GET', body?: unknown) =>
    app.request(`http://localhost${path}`, {
      method,
      headers: {
        Host: 'localhost',
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  return { root, store, files, records: store.assets, connection, runtime, canvas, blob, request }
}

test('an Asset keeps 1–N files with folders, and refuses unsafe or clashing paths', async (t) => {
  const f = await fixture(t)
  const [a, b] = [await f.blob('alpha'), await f.blob('beta')]
  const asset = f.records.create({
    provenance: cli,
    association: { runtimeId: f.runtime.id, windowId: 'w1' },
    files: [
      { path: 'site/index.html', hash: a },
      { path: 'site/img/logo.png', hash: b },
    ],
  })
  assert.deepEqual(
    asset.files.map((file) => [file.path, file.current.version, file.mime]),
    [
      ['site/index.html', 1, 'text/html; charset=utf-8'],
      ['site/img/logo.png', 1, 'image/png'],
    ],
  )
  assert.equal(asset.name, 'site', 'a folder is named as the folder is, without a separator')
  assert.equal(asset.windowId, 'w1')
  for (const path of ['', '/abs', 'a//b', 'a/./b', '../up', 'a/../b', 'back\\slash', 'line\nbreak'])
    assert.throws(() => f.records.create({ provenance: upload, files: [{ path, hash: a }] }))
  assert.throws(
    () =>
      f.records.create({
        provenance: upload,
        files: [
          { path: 'x', hash: a },
          { path: 'x', hash: b },
        ],
      }),
    AssetConflict,
  )
  assert.throws(
    () => f.records.addFiles(asset.id, [{ path: 'site', hash: a }], { provenance: upload }),
    AssetConflict,
    'a path is a file or a folder, never both',
  )
  assert.throws(() =>
    f.records.create({ provenance: upload, files: [{ path: 'gone.txt', hash: 'ab'.repeat(32) }] }),
  )
})

test('replacing a path needs consent, makes a version, and identical content changes nothing', async (t) => {
  const f = await fixture(t)
  const [one, two, three] = [await f.blob('v1'), await f.blob('v2'), await f.blob('v3')]
  const asset = f.records.create({ provenance: upload, files: [{ path: 'report.md', hash: one }] })
  assert.throws(
    () => f.records.addFiles(asset.id, [{ path: 'report.md', hash: two }], { provenance: upload }),
    (error: unknown) => error instanceof AssetConflict && error.paths[0] === 'report.md',
  )
  const before = f.records.get(asset.id)!.updatedAt
  const same = f.records.addFiles(asset.id, [{ path: 'report.md', hash: one }], {
    replace: true,
    provenance: upload,
  })
  assert.deepEqual([same.changed, same.unchanged], [[], ['report.md']])
  assert.equal(same.asset.updatedAt, before, 'no change keeps the update time')
  f.records.addFiles(asset.id, [{ path: 'report.md', hash: two }], {
    replace: true,
    provenance: upload,
  })
  const third = f.records.addFiles(asset.id, [{ path: 'report.md', hash: three }], {
    replace: true,
    description: 'Third draft',
    provenance: upload,
  }).asset
  const file = third.files[0]!
  assert.deepEqual(
    file.versions.map((version) => [version.version, version.hash]),
    [
      [3, three],
      [2, two],
      [1, one],
    ],
  )
  assert.equal(third.description, 'Third draft')
  const restored = f.records.restoreVersion(asset.id, 'report.md', 1).files[0]!
  assert.deepEqual([restored.current.version, restored.current.hash], [4, one])
  assert.equal(
    f.records.restoreVersion(asset.id, 'report.md', 4).files[0]!.current.version,
    4,
    'restoring the current content adds nothing',
  )
})

test('the version cap keeps the newest versions, never reuses numbers, and 0 keeps all', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture(t)
  const hashes = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((text) => f.blob(text)))
  const asset = f.records.create({ provenance: upload, files: [{ path: 'x', hash: hashes[0]! }] })
  for (const hash of hashes.slice(1))
    f.records.addFiles(asset.id, [{ path: 'x', hash }], { replace: true, provenance: upload })
  assert.equal(f.records.get(asset.id)!.files[0]!.versions.length, 5)
  assert.deepEqual(f.records.prunePreview(0), { versions: 0, bytes: 0 })
  assert.deepEqual(f.records.prunePreview(2), { versions: 3, bytes: 3 })
  // Uploads wait an hour for an Asset to name them.
  t.mock.timers.tick(60 * 60_000)
  f.store.updateSettings({ assetVersionLimit: 2 })
  assert.deepEqual(
    f.records.get(asset.id)!.files[0]!.versions.map((version) => version.version),
    [5, 4],
  )
  await f.files.collect()
  assert.deepEqual(await storedBlobs(f.root), [hashes[3]!, hashes[4]!].sort())
  const next = await f.blob('f')
  f.records.addFiles(asset.id, [{ path: 'x', hash: next }], { replace: true, provenance: upload })
  assert.deepEqual(
    f.records.get(asset.id)!.files[0]!.versions.map((version) => version.version),
    [6, 5],
  )
  f.store.updateSettings({ assetVersionLimit: 0 })
  f.records.addFiles(asset.id, [{ path: 'x', hash: await f.blob('g') }], {
    replace: true,
    provenance: upload,
  })
  assert.equal(f.records.get(asset.id)!.files[0]!.versions.length, 3)
})

test('an Asset outlives its cards; deleting it removes every card and undo restores both', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture(t)
  const hash = await f.blob('kept bytes')
  const asset = f.records.create({ provenance: upload, files: [{ path: 'kept.txt', hash }] })
  const other = f.store.put<Canvas>('canvas', { id: testCanvasId(), name: 'Two', nodes: [] })
  f.store.addAssetCard(f.canvas.id, asset.id, { x: 10, y: 20 })
  f.store.addAssetCard(f.canvas.id, asset.id, { x: 99, y: 99 })
  f.store.addAssetCard(other.id, asset.id, { x: 0, y: 0 })
  const card = f.store.get<Canvas>('canvas', f.canvas.id)!.nodes
  assert.equal(card.length, 1, 'a canvas shows an Asset once')
  const view = f.store.canvasView(f.store.get<Canvas>('canvas', f.canvas.id)!)
  assert.equal(view.nodes[0]!.type === 'asset' && view.nodes[0]!.asset.id, asset.id)
  // Removing a card leaves the Asset and its bytes.
  f.store.removeCard(f.canvas.id, card[0]!.id, 'owner')
  await f.files.collect()
  assert(f.records.get(asset.id))
  assert.equal(await readFile(blobFile(f.root, hash), 'utf8'), 'kept bytes')
  f.store.addAssetCard(f.canvas.id, asset.id, { x: 1, y: 2 })
  const { undo } = f.records.removeFiles(asset.id)
  assert(undo)
  assert.equal(f.records.get(asset.id), undefined)
  assert(!f.store.get<Canvas>('canvas', f.canvas.id)!.nodes.length)
  assert(!f.store.get<Canvas>('canvas', other.id)!.nodes.length)
  await f.files.collect()
  assert.equal(await readFile(blobFile(f.root, hash), 'utf8'), 'kept bytes', 'undo keeps the bytes')
  assert(f.records.undoDelete(undo.token))
  assert.equal(f.store.get<Canvas>('canvas', f.canvas.id)!.nodes.length, 1)
  assert.equal(f.store.get<Canvas>('canvas', other.id)!.nodes.length, 1)
  assert.equal(f.records.undoDelete(undo.token), undefined, 'an undo applies once')
  // Uploads wait an hour for an Asset to name them.
  t.mock.timers.tick(60 * 60_000)
  f.records.delete(asset.id)
  t.mock.timers.tick(UNDO_MS)
  await f.files.collect()
  assert.deepEqual(await storedBlobs(f.root), [])
})

test('removing paths takes whole folders, an emptied Asset is deleted, and unknown paths are refused', async (t) => {
  const f = await fixture(t)
  const hash = await f.blob('x')
  const asset = f.records.create({
    provenance: upload,
    files: ['a/1', 'a/2', 'b'].map((path) => ({ path, hash })),
  })
  assert.throws(() => f.records.removeFiles(asset.id, ['missing']), /Not in this Asset/u)
  const partial = f.records.removeFiles(asset.id, ['a'])
  assert.deepEqual([partial.deleted, partial.removed.sort()], [false, ['a/1', 'a/2']])
  assert.deepEqual(
    partial.asset!.files.map((file) => file.path),
    ['b'],
  )
  assert.equal(f.records.removeFiles(asset.id, ['b']).deleted, true)
})

test('HTTP routes create, extend, associate and archive Assets from uploaded content', async (t) => {
  const f = await fixture(t)
  const send = async (text: string) => {
    const response = await fetchLike(f, `/api/blobs?size=${Buffer.byteLength(text)}`, text)
    assert.equal(response.status, 201)
    return (await response.json()) as { hash: string; size: number }
  }
  const index = await send('<h1>hi</h1>'),
    style = await send('h1{}')
  assert.equal(index.hash, createHash('sha256').update('<h1>hi</h1>').digest('hex'))
  assert.equal((await fetchLike(f, '/api/blobs?size=99', 'short')).status, 400)
  const created = await f.request('/api/assets', 'POST', {
    files: [{ path: 'page/index.html', hash: index.hash }],
    name: 'Landing page',
    description: 'A single page site',
    association: { runtimeId: f.runtime.id, windowId: 'w1' },
    canvas: { canvasId: f.canvas.id, x: 0, y: 0 },
  })
  assert.equal(created.status, 201, await created.clone().text())
  const asset = (await created.json()) as { id: string }
  // A name is a title, not a path: one that is, or that no person wrote, is refused outright.
  for (const name of ['a/b', '.hidden', ' ', 'x'.repeat(81)])
    assert.equal(
      (
        await f.request('/api/assets', 'POST', {
          files: [{ path: 'n.txt', hash: index.hash }],
          name,
        })
      ).status,
      400,
      JSON.stringify(name),
    )
  assert.equal(f.store.get<Canvas>('canvas', f.canvas.id)!.nodes[0]!.type, 'asset')
  const conflict = await f.request(`/api/assets/${asset.id}/files`, 'POST', {
    files: [{ path: 'page/index.html', hash: style.hash }],
  })
  assert.equal(conflict.status, 409)
  assert.deepEqual((await conflict.json()).paths, ['page/index.html'])
  assert.equal(
    (
      await f.request(`/api/assets/${asset.id}/files`, 'POST', {
        files: [{ path: 'page/style.css', hash: style.hash }],
      })
    ).status,
    200,
  )
  assert.equal(
    (
      await f.request(`/api/assets/${asset.id}`, 'PATCH', {
        association: { runtimeId: testRuntimeId() },
      })
    ).status,
    400,
    'only an existing Runtime can own an Asset',
  )
  const cleared = await f.request(`/api/assets/${asset.id}`, 'PATCH', { association: null })
  assert.equal((await cleared.json()).runtimeId, undefined)
  const archive = await f.request(`/api/assets/${asset.id}/archive`)
  assert.equal(archive.headers.get('content-type'), 'application/zip')
  assert.match(archive.headers.get('content-disposition')!, /Landing page\.zip/u)
  const zip = Buffer.from(await archive.arrayBuffer())
  assert.equal(zip.readUInt32LE(0), 0x04034b50)
  assert(zip.includes(Buffer.from('page/index.html')) && zip.includes(Buffer.from('<h1>hi</h1>')))
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50)
  assert.equal(zip.readUInt16LE(zip.length - 12), 2, 'the archive lists both files')
  assert.equal(Number(archive.headers.get('content-length')), zip.length, 'its length is exact')
  // A browser download goes through a media ticket, which serves the same archive.
  const ticket = await f.request('/api/media-tickets', 'POST', {
    path: `/api/assets/${asset.id}/archive`,
    download: true,
  })
  assert.equal(ticket.status, 200, await ticket.clone().text())
  const viaTicket = await f.request(((await ticket.json()) as { url: string }).url)
  assert.deepEqual(Buffer.from(await viaTicket.arrayBuffer()), zip)
  const preview = await f.request(`/api/settings/asset-prune?limit=1`)
  assert.deepEqual(await preview.json(), { versions: 0, bytes: 0 })
})

/** Sends a raw body, as a browser upload does. */
function fetchLike(f: Awaited<ReturnType<typeof fixture>>, path: string, body: string) {
  return createApp(
    f.store,
    { username: 'fixture', passwordHash: 'unused' },
    {
      notifications: { subscribe: () => ({ [Symbol.dispose]() {} }) },
    } as unknown as TerminalManager,
    { assets: f.files },
  ).request(`http://localhost${path}`, {
    method: 'POST',
    headers: {
      Host: 'localhost',
      Authorization: 'Bearer owner',
      'Content-Type': 'application/octet-stream',
    },
    body,
  })
}

test('a path that leaves and returns continues its numbers, and a trailing slash names a folder', async (t) => {
  const f = await fixture(t)
  const [one, two, three] = [await f.blob('1'), await f.blob('2'), await f.blob('3')]
  const asset = f.records.create({
    provenance: upload,
    files: ['x', 'kept', 'dir/y'].map((path) => ({ path, hash: one })),
  })
  f.records.addFiles(asset.id, [{ path: 'x', hash: two }], { replace: true, provenance: upload })
  assert.deepEqual(f.records.removeFiles(asset.id, ['dir/']).removed, ['dir/y'])
  f.records.removeFiles(asset.id, ['x'])
  const back = f.records.addFiles(
    asset.id,
    [
      { path: 'x', hash: three },
      { path: 'dir/y', hash: three },
    ],
    { provenance: upload },
  ).asset
  assert.deepEqual(
    back.files.map((file) => [file.path, file.current.version]),
    [
      ['kept', 1],
      ['x', 3],
      ['dir/y', 2],
    ],
    'a returning path never shows a number it had before',
  )
})

test('pushes are dated apart from edits, and each version keeps the connection it was read from', async (t) => {
  const f = await fixture(t)
  const [a, b, c] = [await f.blob('a'), await f.blob('b'), await f.blob('c')]
  const other = f.store.put<Connection>('connection', {
    id: testConnectionId(),
    name: 'Other',
    transport: 'local',
  })
  f.store.put<Runtime>('runtime', {
    id: testRuntimeId(),
    connectionId: other.id,
    name: 'herdr',
    runtime: 'herdr',
  })
  const fromA = { connectionId: f.connection.id, sourceKey: 'key-a', path: '/a/site/page.html' },
    fromB = { connectionId: other.id, sourceKey: 'key-b', path: '/b/page.html' }
  const asset = f.records.create({
    provenance: cli,
    pushed: true,
    files: [{ path: 'page.html', hash: a, origin: fromA }],
  })
  const pushed = asset.pushedAt
  assert(pushed)
  assert.equal(f.records.update(asset.id, { description: 'Edited' }).pushedAt, pushed)
  assert.equal(
    f.records.addFiles(asset.id, [{ path: 'notes.txt', hash: c }], { provenance: upload }).asset
      .pushedAt,
    pushed,
    'a browser adding files is not a push',
  )
  const later = f.records.addFiles(asset.id, [{ path: 'page.html', hash: b, origin: fromB }], {
    replace: true,
    pushed: true,
    provenance: cli,
  }).asset
  assert(later.pushedAt! >= pushed)
  assert.deepEqual(f.records.file(asset.id, 'page.html')?.origin, fromB)
  assert.deepEqual(f.records.file(asset.id, 'page.html', 1)?.origin, fromA)
  assert.equal(f.records.file(asset.id, 'notes.txt')?.origin, undefined)
  const restored = f.records.restoreVersion(asset.id, 'page.html', 1)
  assert.deepEqual(f.records.file(asset.id, 'page.html')?.origin, fromA, 'its origin comes back')
  assert.equal(restored.files[0]!.current.sourcePreview, true)
  assert.equal(restored.files[1]!.current.sourcePreview, undefined)
  const uploaded = f.records.create({ provenance: upload, files: [{ path: 'x', hash: c }] })
  assert.equal(uploaded.pushedAt, undefined)
})

test('an Asset made with its card is made whole or not at all', async (t) => {
  const f = await fixture(t)
  const hash = await f.blob('x')
  const full = f.store.put<Canvas>('canvas', {
    id: testCanvasId(),
    name: 'Full',
    nodes: Array.from({ length: 500 }, () => ({
      id: randomUUID(),
      type: 'note' as const,
      title: '',
      content: '',
      color: 'yellow' as const,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    })),
  })
  assert.throws(
    () =>
      f.records.create({
        provenance: upload,
        files: [{ path: 'x', hash }],
        card: { canvasId: full.id, x: 0, y: 0 },
      }),
    /too many items/u,
  )
  assert.deepEqual(f.records.views(), [], 'no Asset is left without the card it was made with')
  const made = f.records.create({
    provenance: upload,
    files: [{ path: 'x', hash }],
    card: { canvasId: f.canvas.id, x: 5, y: 6 },
  })
  const [card] = f.store.get<Canvas>('canvas', f.canvas.id)!.nodes
  assert.deepEqual(card?.type === 'asset' && [card.assetId, card.x, card.y], [made.id, 5, 6])
})

test('undoing a deletion skips a canvas that filled up meanwhile', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture(t)
  const hash = await f.blob('x')
  const asset = f.records.create({
    provenance: upload,
    files: [{ path: 'x', hash }],
    card: { canvasId: f.canvas.id, x: 0, y: 0 },
  })
  const { token } = f.records.delete(asset.id)
  const canvas = f.store.get<Canvas>('canvas', f.canvas.id)!
  canvas.nodes = Array.from({ length: MAX_CANVAS_ITEMS }, () => ({
    id: randomUUID(),
    type: 'note' as const,
    title: '',
    content: '',
    color: 'yellow' as const,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
  }))
  f.store.put<Canvas>('canvas', canvas)
  assert(f.records.undoDelete(token), 'the Asset comes back')
  assert.equal(f.store.get<Canvas>('canvas', f.canvas.id)!.nodes.length, MAX_CANVAS_ITEMS)
})

test('timelines come a page at a time, newest first, for everything or one terminal', async (t) => {
  const f = await fixture(t)
  const hash = await f.blob('page')
  const terminal = { runtimeId: f.runtime.id, windowId: 'w1' }
  // Created one after another: the clock may not move between them, the row order still does.
  const made = Array.from({ length: 7 }, (_, index) =>
    f.records.create({
      provenance: { kind: index % 2 ? 'cli' : 'upload' },
      ...(index % 2 ? { association: terminal } : {}),
      files: [{ path: `file-${index}.txt`, hash }],
    }),
  )
  const newest = made.map((asset) => asset.id).reverse()
  const first = f.records.page({ order: 'created', size: 3 })
  assert.deepEqual([first.total, first.page], [7, 1])
  assert.deepEqual(
    first.items.map((asset) => asset.id),
    newest.slice(0, 3),
  )
  assert.deepEqual(
    f.records.page({ order: 'created', size: 3, page: 3 }).items.map((asset) => asset.id),
    newest.slice(6),
  )
  // A page past the end is the last one.
  assert.equal(f.records.page({ order: 'created', size: 3, page: 9 }).page, 3)
  // Focus finds the page that holds an Asset.
  const focused = f.records.page({ order: 'created', size: 3, focus: made[1]!.id })
  assert.equal(focused.page, 2)
  assert(focused.items.some((asset) => asset.id === made[1]!.id))
  // One terminal's own Assets.
  const own = f.records.page({ order: 'created', size: 50, ...terminal })
  assert.deepEqual(
    own.items.map((asset) => asset.id),
    newest.filter((id) => made.find((asset) => asset.id === id)!.windowId === 'w1'),
  )
  assert.equal(own.total, 3)
  // By last content change: renaming is not new material and does not move an Asset.
  f.records.update(made[0]!.id, { description: 'edited' })
  assert.equal(f.records.page({ order: 'updated', size: 1 }).items[0]!.id, newest[0])
  // New files are: that Asset moves to the top.
  await new Promise((resolve) => setTimeout(resolve, 2))
  f.records.addFiles(made[0]!.id, [{ path: 'extra.txt', hash }], { provenance: upload })
  assert.equal(f.records.page({ order: 'updated', size: 1 }).items[0]!.id, made[0]!.id)
  // Over HTTP, with the browser's query.
  const response = await f.request(
    `/api/assets?order=created&size=2&page=2&runtimeId=${f.runtime.id}&windowId=w1`,
  )
  assert.equal(response.status, 200)
  const body = (await response.json()) as { items: { id: string }[]; total: number; page: number }
  assert.deepEqual([body.total, body.page, body.items.length], [3, 2, 1])
  assert.equal((await f.request('/api/assets?windowId=w1')).status, 400)
  assert.equal((await f.request('/api/assets?size=500')).status, 400)
  // Only what one kind of write created, alone or with a terminal.
  const cli = f.records.page({ order: 'created', size: 50, provenance: 'cli' })
  assert.deepEqual(
    cli.items.map((asset) => asset.id),
    newest.filter((id) => made.find((asset) => asset.id === id)!.provenance.kind === 'cli'),
  )
  assert.equal(f.records.page({ order: 'created', size: 50, provenance: 'scan' }).total, 0)
  const filtered = (await (
    await f.request(`/api/assets?provenance=upload&runtimeId=${f.runtime.id}&windowId=w1`)
  ).json()) as { total: number }
  assert.equal(filtered.total, 0, 'filters combine')
  assert.equal(
    ((await (await f.request('/api/assets?provenance=upload')).json()) as { total: number }).total,
    4,
  )
  assert.equal((await f.request('/api/assets?provenance=terminal')).status, 400)
})

test('provenance records each write with its names then, and nothing can change it', async (t) => {
  const f = await fixture(t)
  const [a, b] = [await f.blob('a'), await f.blob('b')]
  const asset = f.records.create({
    provenance: { kind: 'cli', connection: 'Fixture', window: 'Build' },
    association: { runtimeId: f.runtime.id, windowId: 'w1' },
    files: [{ path: 'notes.md', hash: a, sourcePath: '/home/u/notes.md' }],
  })
  const pushed = { kind: 'cli', connection: 'Fixture', window: 'Build', path: '/home/u/notes.md' }
  assert.deepEqual(asset.provenance, pushed)
  assert.deepEqual(asset.files[0]!.current.provenance, pushed)
  // Names are what they were: a later write, a restore and a new place all leave the record of
  // the first write alone.
  f.records.addFiles(asset.id, [{ path: 'notes.md', hash: b }], {
    replace: true,
    provenance: upload,
  })
  f.records.update(asset.id, { association: null, description: 'Moved' })
  const restored = f.records.restoreVersion(asset.id, 'notes.md', 1)
  assert.deepEqual(restored.provenance, pushed)
  assert.deepEqual(
    restored.files[0]!.versions.map((version) => [version.version, version.provenance]),
    [
      [3, { kind: 'upload', restoredFrom: 1 }],
      [2, { kind: 'upload' }],
      [1, pushed],
    ],
  )
  assert.equal(restored.files[0]!.current.hash, a)
  // An Asset made of several files records the write, and each version its own path.
  const several = f.records.create({
    provenance: { kind: 'scan', connection: 'Renamed' },
    files: [
      { path: 'one.txt', hash: a, sourcePath: '/srv/one.txt' },
      { path: 'two.txt', hash: b, sourcePath: '/srv/two.txt' },
    ],
  })
  assert.deepEqual(several.provenance, { kind: 'scan', connection: 'Renamed' })
  assert.equal(several.files[1]!.current.provenance.path, '/srv/two.txt')
  // The database itself refuses to change a record, column by column, in either table.
  for (const [table, key] of [
    ['assets', 'id=?'],
    ['asset_versions', 'asset_id=?'],
  ] as const)
    for (const [column, value] of [
      ['provenance_kind', 'upload'],
      ['provenance_connection', 'Other'],
      ['provenance_window', null],
      ['provenance_path', '/elsewhere'],
      ['provenance_restored_from', 2],
    ] as const)
      assert.throws(
        () =>
          f.store.db.prepare(`UPDATE ${table} SET ${column}=? WHERE ${key}`).run(value, asset.id),
        /Asset provenance cannot change/,
        `${table}.${column}`,
      )
  // Writing the same value is no change, so other edits of the row go on.
  f.store.db
    .prepare("UPDATE assets SET provenance_kind='cli', description='x' WHERE id=?")
    .run(asset.id)
  assert.equal(f.records.get(asset.id)!.description, 'x')
})

test("a browser upload is the user's, with no names, whatever terminal it belongs to", async (t) => {
  const f = await fixture(t)
  const hash = await f.blob('uploaded')
  const created = (await (
    await f.request('/api/assets', 'POST', {
      files: [{ path: 'a.txt', hash }],
      association: { runtimeId: f.runtime.id, windowId: 'w1' },
    })
  ).json()) as { id: string; provenance: unknown }
  assert.deepEqual(created.provenance, { kind: 'upload' })
  const other = await f.blob('more')
  const added = (await (
    await f.request(`/api/assets/${created.id}/files`, 'POST', {
      files: [{ path: 'b.txt', hash: other }],
    })
  ).json()) as { asset: AssetView }
  assert.deepEqual(added.asset.files[1]!.current.provenance, { kind: 'upload' })
})

test('the shared state holds a summary of Assets, not the Assets themselves', async (t) => {
  const f = await fixture(t)
  const hash = await f.blob('summary')
  const terminal = { runtimeId: f.runtime.id, windowId: 'w1' }
  const before = f.store.snapshot().assets
  assert.deepEqual(before, {
    revision: before.revision,
    count: 0,
    unread: 0,
    unseen: [],
  })
  // Reads and changes are compared by the millisecond.
  const tick = () => new Promise((resolve) => setTimeout(resolve, 2))
  await tick()
  const announced: Omit<CanvasNotification, 'id'>[] = []
  f.store.on('asset-push', (push: Omit<CanvasNotification, 'id'>) => announced.push(push))
  const pushed = f.records.create({
    provenance: cli,
    pushed: true,
    association: terminal,
    files: [{ path: 'report.md', hash }],
  })
  f.records.create({ provenance: upload, files: [{ path: 'notes.txt', hash }] })
  const after = f.store.snapshot()
  assert(after.assets.revision > before.revision, 'every change moves the revision on')
  assert.equal(after.assets.count, 2)
  assert.deepEqual(after.assets.unseen, [`${f.runtime.id}/w1`])
  assert.deepEqual(
    announced,
    [
      {
        kind: 'asset',
        assetId: pushed.id,
        title: 'report.md',
        connectionId: f.connection.id,
        runtimeId: f.runtime.id,
        windowId: 'w1',
      },
    ],
    'a push is announced as it happens, once; an upload is not a push',
  )
  assert.equal('assetSeen' in after, false)
  assert.equal(after.assets.unread, 2)
  assert.equal(f.records.get(pushed.id)!.unread, true, 'a card sees it too')
  // Opening one Asset reads that one; a terminal's dot stays while it holds another unread.
  await tick()
  assert.equal((await f.request(`/api/assets/${pushed.id}/read`, 'POST')).status, 204)
  const read = f.store.snapshot().assets
  assert.deepEqual([read.unseen, read.unread], [[], 1], 'the browser upload is still unread')
  // A timeline's rows carry each Asset's own flag, so the revision moves and they are read again.
  assert(read.revision > after.assets.revision, 'a read moves the revision on')
  await tick()
  const again = f.records.create({
    provenance: cli,
    association: terminal,
    files: [{ path: 'again.md', hash }],
  })
  assert.deepEqual(
    f.store.snapshot().assets.unseen,
    [`${f.runtime.id}/w1`],
    'the new one is unread',
  )
  await tick()
  for (const asset of f.records.views()) f.records.markRead(asset.id)
  assert.deepEqual([f.store.snapshot().assets.unseen, f.store.snapshot().assets.unread], [[], 0])
  assert(again.id)
  // Reading one already read tells no browser.
  let published = 0
  const quiet = f.store.snapshot().assets.revision
  f.store.on('change', () => published++)
  f.records.markRead(again.id)
  assert.equal(published, 0)
  assert.equal(f.store.snapshot().assets.revision, quiet, 'nor does its revision')
})

test('an Asset nobody opened is still unread when the server starts again', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-unread-'))
  const path = join(root, 'canvas.db')
  const first = new Store(path)
  first.db.prepare("INSERT INTO blobs(hash,size,created_at) VALUES('kept',2,1)").run()
  const created = first.assets.create({
    provenance: upload,
    files: [{ path: 'a.txt', hash: 'kept' }],
  })
  assert.equal(first.assets.get(created.id)!.unread, true)
  first.close()
  // Starting again is not opening: only a person reads an Asset.
  const second = new Store(path)
  t.after(async () => {
    second.close()
    await rm(root, { recursive: true, force: true })
  })
  assert.equal(second.assets.get(created.id)!.unread, true)
  second.assets.markRead(created.id)
  assert.equal(second.assets.get(created.id)!.unread, false)
})

test('a database from before names gives every Asset one, marked apart where two would share it', () => {
  // The shape a 0.7.0 server left: no name column, and Assets with files, or with none.
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE assets (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, deleted_at INTEGER);
    CREATE TABLE asset_entries (asset_id TEXT NOT NULL, path TEXT NOT NULL, position INTEGER NOT NULL);
    INSERT INTO assets VALUES ('cvsa_aaaaaaaaaaaa', 1, NULL);
    INSERT INTO assets VALUES ('cvsa_bbbbbbbbbbbb', 2, NULL);
    INSERT INTO assets VALUES ('cvsa_cccccccccccc', 3, NULL);
    INSERT INTO asset_entries VALUES ('cvsa_aaaaaaaaaaaa', 'notes.md', 0);
    INSERT INTO asset_entries VALUES ('cvsa_bbbbbbbbbbbb', 'notes.md', 0);
    INSERT INTO asset_entries VALUES ('cvsa_bbbbbbbbbbbb', 'other.md', 1);
  `)
  assetNameSchema(db)
  assetNameSchema(db)
  const rows = db.prepare('SELECT id, name FROM assets ORDER BY created_at').all() as Array<{
    id: string
    name: string
  }>
  assert.equal(rows[0]!.name, 'notes.md')
  // Two Assets keep two names: the second one says which it is, its own id's tail.
  assert.match(rows[1]!.name, /^notes\.md-bbbbbb$/u)
  assert.equal(rows[2]!.name, 'Asset', 'an Asset with no file still has a name')
})
