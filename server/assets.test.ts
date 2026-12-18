import { createTestNote } from './test-note.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hash as cryptoHash, randomUUID } from 'node:crypto'
import { AssetStore } from './assets.ts'
import { createApp } from './app.ts'
import { Store, type Canvas, type Connection, type Runtime } from './state.ts'
import type { TerminalManager } from './terminals.ts'
import type { Readable } from 'node:stream'
import { blobFile, blobUrl, partials, storedBlobs } from './test-blobs.ts'
import { testCanvasId, testRuntimeId, testConnectionId } from './test-ids.ts'

async function streamText(stream: Readable) {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString()
}

async function waitForRemoval(path: string) {
  const deadline = Date.now() + 1000
  while (Date.now() < deadline) {
    if (!(await stat(path).catch(() => undefined))) return
    await sleep(5)
  }
  assert.fail('asset bytes were not removed after their last canvas reference')
}

async function fixture(t: TestContext, options: { temporaryTtlMs?: number } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-assets-'))
  const store = new Store(join(dir, 'canvas.db'))
  const assets = new AssetStore(dir, store, options)
  const app = createApp(
    store,
    { username: 'fixture', passwordHash: 'unused' },
    {
      closeAll: async () => {},
      notifications: { subscribe: () => ({ [Symbol.dispose]() {} }) },
    } as unknown as TerminalManager,
    { assets },
  )
  store.addSession('test')
  t.after(async () => {
    await assets.close()
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  const headers = {
    Host: 'localhost',
    Authorization: 'Bearer test',
    'Content-Type': 'application/json',
  }
  const request = (path: string, method = 'GET', body?: unknown, authenticated = true) =>
    app.request(`http://localhost${path}`, {
      method,
      headers: authenticated ? headers : { Host: 'localhost' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const connectionId = testConnectionId(),
    runtimeId = testRuntimeId(),
    windowId = 'w1'
  store.put<Connection>('connection', { id: connectionId, name: 'Fixture', transport: 'local' })
  store.put<Runtime>('runtime', {
    id: runtimeId,
    connectionId,
    name: 'herdr',
    runtime: 'herdr',
  })
  const note = createTestNote(store, { x: 600, y: 60 })
  const canvas = store.put<Canvas>('canvas', {
    id: testCanvasId(),
    name: 'Files',
    nodes: [
      {
        id: store.terminalId(runtimeId, windowId),
        type: 'terminal',
        runtimeId,
        spaceId: 'space',
        windowId,
        x: 40,
        y: 60,
        width: 480,
        height: 302,
      },
      note,
    ],
  })
  const begin = (filename: string, size: number) => assets.begin({ filename, size })
  /** A note on the canvas owns persistent uploads; Overview's downloads are staged. */
  const context = (canvasId: string = canvas.id) =>
    canvasId === 'overview'
      ? ({ staged: { kind: 'cli', runtimeId, windowId, connection: 'Fixture' } } as const)
      : { noteId: note.id }
  return { dir, store, assets, request, canvas, note, connectionId, windowId, begin, context }
}

test('attachments stream to private storage and publish metadata with their note', async (t) => {
  const f = await fixture(t)
  const events = await f.request('/api/events'),
    reader = events.body!.getReader()
  t.after(() => reader.cancel())
  await reader.read()
  const content = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    Buffer.alloc(3 * 1024 * 1024, 7),
  ])
  const upload = await f.begin('landscape.png', content.length)
  for (let offset = 0; offset < content.length; offset += 64 * 1024)
    await upload.write(content.subarray(offset, offset + 64 * 1024))
  const { temporary, ...asset } = await upload.complete(f.context())
  assert.equal(temporary, false)
  assert.deepEqual(
    { mime: asset.mime, size: asset.size },
    { mime: 'image/png', size: content.length },
  )
  const view = f.store.canvasView(f.store.get<Canvas>('canvas', f.canvas.id)!)
  const note = view.nodes.find((node) => node.type === 'note')
  assert(note && note.type === 'note')
  assert.deepEqual(note.attachments, [asset])
  const update = new TextDecoder().decode((await reader.read()).value)
  assert.match(update, new RegExp(asset.id))
  assert.match(update, /landscape\.png/u)
  const read = await f.assets.read(asset.id)
  assert(read)
  assert.deepEqual(Buffer.from(await streamText(read.body), 'binary').length, content.length)
  const stored = await stat(blobFile(f.dir, asset.hash))
  assert.equal(stored.mode & 0o777, 0o600)
  const reopened = new Store(join(f.dir, 'canvas.db'))
  assert.deepEqual(reopened.noteAttachments(note.id), [asset])
  reopened.close()
})

test('stored files expose transport metadata without a rendering decision', async (t) => {
  const f = await fixture(t),
    bytes = Buffer.from([0, 1, 2, 3])
  for (const [filename, mime] of [
    ['recording.mp4', 'video/mp4'],
    ['unknown.data', 'application/octet-stream'],
  ]) {
    const upload = await f.begin(filename!, bytes.length)
    await upload.write(bytes)
    const asset = await upload.complete(f.context())
    assert.equal(asset.mime, mime)
    assert.equal('preview' in asset, false)
    const response = await f.request(`${blobUrl(asset)}`)
    assert.equal(response.headers.get('content-type'), mime)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
  }
})

test('authenticated file routes stream previews safely and support explicit attachment', async (t) => {
  const f = await fixture(t),
    content = Buffer.from('private notes\n')
  const upload = await f.begin('notes.txt', content.length)
  await upload.write(content)
  const { temporary, ...asset } = await upload.complete(f.context())
  assert.equal(temporary, false)
  assert(asset)
  const path = `${blobUrl(asset)}`
  assert.equal((await f.request(path, 'GET', undefined, false)).status, 401)
  const inline = await f.request(path)
  assert.equal(inline.status, 200)
  assert.equal(await inline.text(), content.toString())
  assert.match(inline.headers.get('content-disposition')!, /^inline;/u)
  assert.equal(
    inline.headers.get('content-security-policy'),
    "default-src 'none'; sandbox; frame-ancestors 'self'",
  )
  assert.equal(inline.headers.get('x-content-type-options'), 'nosniff')
  const attachment = await f.request(`${path}?download=1`)
  assert.match(attachment.headers.get('content-disposition')!, /^attachment;/u)
  assert.equal(await attachment.text(), content.toString())
  const head = await f.request(path, 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), String(content.length))
  assert.equal(await head.text(), '')
  assert.equal((await f.request(`/api/files/${randomUUID()}`)).status, 404)
})

test('PDF responses allow the native viewer while keeping same-origin embedding', async (t) => {
  const f = await fixture(t),
    content = Buffer.from('%PDF-1.7\n%%EOF\n')
  const upload = await f.begin('report.pdf', content.length)
  await upload.write(content)
  const { temporary, ...asset } = await upload.complete(f.context())
  assert.equal(temporary, false)
  assert(asset)
  const response = await f.request(`${blobUrl(asset)}`)
  assert.equal(response.headers.get('content-type'), 'application/pdf')
  assert.match(response.headers.get('content-disposition')!, /^inline;/u)
  assert.equal(
    response.headers.get('content-security-policy'),
    "default-src 'none'; frame-ancestors 'self'",
  )
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), content)
})

test('an upload whose note is gone keeps nothing', async (t) => {
  const f = await fixture(t)
  const upload = await f.begin('kept.txt', 3)
  await upload.write(Buffer.from('abc'))
  const asset = await upload.complete(f.context())
  const orphan = await f.begin('discard.txt', 1)
  await orphan.write(Buffer.from('x'))
  await assert.rejects(orphan.complete({ noteId: 'missing-note' }), /destination no longer exists/u)
  assert.deepEqual(await storedBlobs(f.dir), [asset.hash])
})

test('abandoned and overlong uploads do not retain partial files', async (t) => {
  const f = await fixture(t),
    upload = await f.begin('partial.bin', 8)
  await upload.write(Buffer.from('four'))
  await assert.rejects(upload.complete(f.context()), /ended before declared length/u)
  await upload.abort()
  const excess = await f.begin('excess.bin', 1)
  await assert.rejects(excess.write(Buffer.from('too much')), /exceeded declared length/u)
  await excess.abort()
  const large = await f.begin('large.bin', 5 * 1024 * 1024 * 1024)
  await large.abort()
  assert.deepEqual(await partials(f.dir), [])
  assert.deepEqual(await storedBlobs(f.dir), [])
})

test('aborting while completion is awaiting disk sync leaves neither a file nor a card', async (t) => {
  const f = await fixture(t),
    upload = await f.begin('cancelled.txt', 4)
  await upload.write(Buffer.from('test'))
  const complete = upload.complete(f.context())
  const failed = assert.rejects(complete, /Upload is closed|closed|file descriptor/iu)
  await upload.abort()
  await failed
  assert.deepEqual(f.store.attachmentIds(), [])
  assert.deepEqual(await partials(f.dir), [])
  assert.deepEqual(await storedBlobs(f.dir), [])
})

test('overview stages complete bytes while an upload to a deleted note keeps nothing', async (t) => {
  const f = await fixture(t)
  const overview = await f.begin('overview.txt', 3)
  await overview.write(Buffer.from('abc'))
  const staged = await overview.complete(f.context('overview'))
  assert.equal(staged.temporary, true)
  assert.equal(
    await f.assets.read(staged.id),
    undefined,
    'staged files are not public persistent assets',
  )
  const first = await f.assets.readTemporary(staged.id)
  assert(first)
  assert.equal(await streamText(first.body), 'abc')
  const again = await f.assets.readTemporary(staged.id)
  assert(again, 'native download can retry the same staged bytes until expiry')
  assert.equal(await streamText(again.body), 'abc')
  const deleted = await f.begin('removed.txt', 3)
  await deleted.write(Buffer.from('abc'))
  f.store.remove('canvas', f.canvas.id)
  f.store.remove('note', f.note.id)
  await assert.rejects(deleted.complete(f.context()), /destination no longer exists/u)
  assert.deepEqual(f.store.attachmentIds(), [])
  assert.equal(f.store.get('canvas', f.canvas.id), undefined)
  assert.deepEqual(await partials(f.dir), [])
  assert.deepEqual(await storedBlobs(f.dir), [staged.hash], 'only the staged copy owns these bytes')
  f.assets.discardTemporary(staged.id)
  await f.assets.collect()
  assert.equal(await f.assets.readTemporary(staged.id), undefined)
  assert.deepEqual(await partials(f.dir), [])
  assert.deepEqual(await storedBlobs(f.dir), [])
})

test('temporary uploads expire without interrupting a reader or deleting persistent files', async (t) => {
  const f = await fixture(t, { temporaryTtlMs: 60 })
  const permanent = await f.begin('saved.txt', 4)
  await permanent.write(Buffer.from('kept'))
  const asset = await permanent.complete(f.context())
  const upload = await f.begin('temporary.txt', 6)
  await upload.write(Buffer.from('staged'))
  const staged = await upload.complete(f.context('overview'))
  const read = await f.assets.readTemporary(staged.id)
  assert(read)
  await waitForRemoval(blobFile(f.dir, staged.hash))
  assert.equal(await f.assets.readTemporary(staged.id), undefined)
  assert.equal(
    await streamText(read.body),
    'staged',
    'an already opened file remains readable after expiry unlinks its name',
  )
  assert.equal(await readFile(blobFile(f.dir, asset.hash), 'utf8'), 'kept')
})

test('restart recovery removes interrupted writes and unowned blobs and keeps stored content', async (t) => {
  const f = await fixture(t),
    upload = await f.begin('saved.txt', 4)
  await upload.write(Buffer.from('kept'))
  const asset = await upload.complete(f.context())
  const partial = `${randomUUID()}.part`,
    orphan = 'ff'.repeat(32)
  await writeFile(join(f.dir, 'tmp', partial), 'partial', { mode: 0o600 })
  await writeFile(join(f.dir, 'tmp', 'unmanaged.txt'), 'unmanaged', { mode: 0o600 })
  await mkdir(join(f.dir, 'blobs', 'ff'), { recursive: true, mode: 0o700 })
  await writeFile(blobFile(f.dir, orphan), 'crashed before its owner', { mode: 0o600 })
  const restarted = new AssetStore(f.dir, f.store)
  try {
    const saved = await restarted.read(asset.id)
    assert(saved)
    assert.equal(await streamText(saved.body), 'kept')
    assert.deepEqual(await partials(f.dir), [])
    assert.equal(await readFile(join(f.dir, 'tmp', 'unmanaged.txt'), 'utf8'), 'unmanaged')
    assert.deepEqual(await storedBlobs(f.dir), [asset.hash])
  } finally {
    await restarted.close()
  }
})

test('closing asset storage forgets staged uploads without deleting persistent assets', async (t) => {
  const f = await fixture(t),
    saved = await f.begin('saved.txt', 4)
  await saved.write(Buffer.from('kept'))
  const permanent = await saved.complete(f.context())
  const upload = await f.begin('temporary.txt', 4)
  await upload.write(Buffer.from('temp'))
  const temporary = await upload.complete(f.context('overview'))
  await f.assets.close()
  assert.equal(await f.assets.readTemporary(temporary.id), undefined)
  assert.deepEqual(await partials(f.dir), [])
  assert.equal(await readFile(blobFile(f.dir, permanent.hash), 'utf8'), 'kept')
})

test('identical content is stored once, and its blob outlives every owner but the last', async (t) => {
  const f = await fixture(t)
  const write = async (filename: string, canvas?: string) => {
    const upload = await f.begin(filename, 4)
    await upload.write(Buffer.from('same'))
    return upload.complete(f.context(canvas))
  }
  const [first, second, staged] = await Promise.all([
    write('first.txt'),
    write('second.txt'),
    write('staged.txt', 'overview'),
  ])
  assert.equal(first.hash, cryptoHash('sha256', 'same'))
  assert.equal(second.hash, first.hash)
  assert.equal(staged.hash, first.hash)
  assert.notEqual(first.id, second.id, 'each owner keeps its own name and identity')
  assert.deepEqual(await storedBlobs(f.dir), [first.hash])
  assert.deepEqual(await partials(f.dir), [])
  const canvas = f.store.get<Canvas>('canvas', f.canvas.id)!
  f.store.put('canvas', { ...canvas, nodes: canvas.nodes.filter((node) => node.type !== 'note') })
  await f.assets.collect()
  assert(f.store.attachment(first.id), 'unplaced notes keep their files')
  f.store.remove('note', f.note.id)
  await f.assets.collect()
  assert.equal(f.store.attachment(first.id), undefined)
  assert.deepEqual(await storedBlobs(f.dir), [first.hash], 'the staged download still owns it')
  f.assets.discardTemporary(staged.id)
  await f.assets.collect()
  assert.deepEqual(await storedBlobs(f.dir), [])
  assert.equal(f.store.blobSize(first.hash), undefined)
})

test('Hono content types retain sandbox and nosniff headers for markup and code', async (t) => {
  const f = await fixture(t)
  for (const extension of ['html', 'svg', 'js', 'mjs', 'cjs']) {
    const upload = await f.begin(`sample.${extension}`, 3)
    await upload.write(Buffer.from('abc'))
    const { temporary, ...asset } = await upload.complete(f.context())
    assert.equal(temporary, false)
    assert(asset)
    assert.equal('preview' in asset, false)
    const response = await f.request(`${blobUrl(asset)}`)
    assert.match(response.headers.get('content-disposition')!, /^inline;/u)
    assert.match(response.headers.get('content-security-policy')!, /sandbox/)
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(await response.text(), 'abc')
  }
})
