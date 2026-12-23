import { createTestNote } from './test-note.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import type { ReadStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MediaTickets } from './media.ts'
import { AssetStore } from './assets.ts'
import { createApp } from './app.ts'
import { Store } from './state.ts'
import type { TerminalManager } from './terminals.ts'
import { blobUrl } from './test-blobs.ts'

const blob = `/api/blobs/${'a'.repeat(64)}`

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-media-')),
    store = new Store(join(dir, 'state.db'))
  store.access.addSession('owner')
  store.access.addSession('other')
  const bytes = Buffer.from('%PDF-1.7\nfixture\n%%EOF\n')
  const app = createApp(
    store,
    { username: 'fixture', passwordHash: 'unused' },
    {} as TerminalManager,
    {
      allowedOrigins: new Set(['https://canvas.example.com']),
      openDownload: async (id, session) =>
        id === 'file' && session === 'owner'
          ? {
              body: Readable.from([bytes.subarray(0, 8), bytes.subarray(8)]),
              headers: {
                'Content-Type': 'application/pdf',
                'Content-Length': String(bytes.length),
                'Content-Disposition': 'attachment; filename="report.pdf"',
              },
              previewHeaders: {
                'Content-Type': 'application/pdf',
                'Content-Length': String(bytes.length),
                'Content-Disposition': 'inline; filename="report.pdf"',
              },
            }
          : undefined,
    },
  )
  t.after(async () => {
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  const call = (
    path: string,
    method = 'GET',
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.request(`http://canvas.test${path}`, {
      method,
      headers: {
        Origin: 'https://canvas.example.com',
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  return { store, bytes, call }
}

test('cross-origin API accepts only configured exact origins and uses no credentials', async (t) => {
  const f = await fixture(t)
  const preflight = await f.call('/api/state', 'OPTIONS', undefined, {
    Authorization: '',
    'Access-Control-Request-Headers': 'authorization,content-type',
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://canvas.example.com')
  assert.match(preflight.headers.get('access-control-allow-headers')!, /Authorization/u)
  assert.equal(preflight.headers.get('access-control-allow-credentials'), null)
  assert.equal((await f.call('/api/state')).status, 200)
  assert.equal(
    (
      await f.call('/api/state', 'GET', undefined, {
        Origin: 'https://canvas.example.com.other.test',
      })
    ).status,
    403,
  )
  assert.equal((await f.call('/api/state', 'GET', undefined, { Origin: 'null' })).status, 403)
})

test('media tickets authorize exact objects and stream reusable PDF range, preview and download responses', async (t) => {
  const f = await fixture(t)
  assert.equal(
    (
      await f.call(
        '/api/media-tickets',
        'POST',
        { path: '/api/downloads/file' },
        { Authorization: '' },
      )
    ).status,
    401,
  )
  assert.equal(
    (
      await f.call(
        '/api/media-tickets',
        'POST',
        { path: '/api/downloads/file' },
        { Authorization: 'Bearer other' },
      )
    ).status,
    404,
  )
  for (const path of [
    '/api/state',
    '/api/downloads/file?preview=1',
    `https://other.test${blob}/file`,
    blob + '/../state',
    '/api/blobs/not-a-hash/file',
  ])
    assert.equal((await f.call('/api/media-tickets', 'POST', { path })).status, 400)
  const result = await f.call('/api/media-tickets', 'POST', { path: '/api/downloads/file' })
  assert.equal(result.status, 200)
  const { url } = await result.json()
  assert.match(url, /^\/api\/media\/[A-Za-z0-9_-]{43}$/u)
  const response = await f.call(url, 'GET', undefined, { Authorization: '' })
  assert.equal(response.status, 200)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), f.bytes)
  assert.match(response.headers.get('content-disposition')!, /^inline/u)
  assert.equal(response.headers.get('cross-origin-resource-policy'), 'cross-origin')
  assert.equal(response.headers.get('x-frame-options'), null)
  assert.equal(
    response.headers.get('content-security-policy'),
    "default-src 'none'; frame-ancestors 'self' https://canvas.example.com",
  )
  for (const [range, start, end] of [
    ['bytes=2-10', 2, 11],
    ['bytes=-4', f.bytes.length - 4, f.bytes.length],
    ['bytes=9-', 9, f.bytes.length],
  ] as const) {
    const partial = await f.call(url, 'GET', undefined, { Authorization: '', Range: range })
    assert.equal(partial.status, 206)
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), f.bytes.subarray(start, end))
    assert.equal(
      partial.headers.get('content-range'),
      `bytes ${start}-${end - 1}/${f.bytes.length}`,
    )
  }
  const head = await f.call(url, 'HEAD', undefined, { Authorization: '' })
  assert.equal(head.headers.get('content-length'), String(f.bytes.length))
  assert.equal(await head.text(), '')
  assert.equal((await f.call(url, 'GET', undefined, { Range: 'bytes=999-' })).status, 416)
  const download = await (
    await f.call('/api/media-tickets', 'POST', { path: '/api/downloads/file', download: true })
  ).json()
  const attachment = await f.call(download.url, 'GET', undefined, { Authorization: '' })
  assert.match(attachment.headers.get('content-disposition')!, /^attachment/u)
  await attachment.body?.cancel()
  f.store.access.removeSession('owner')
  assert.equal((await f.call(url, 'GET', undefined, { Authorization: '' })).status, 404)
})

test('media tickets expire and active formats stay sandboxed', async () => {
  let now = 1000,
    active = true
  const tickets = new MediaTickets(
    () => active,
    async () => ({
      body: Readable.from(['<svg/>']),
      headers: {
        'Content-Type': 'image/svg+xml',
        'Content-Length': '6',
        'X-Frame-Options': 'DENY',
      },
    }),
    new Set(['https://canvas.example.com']),
    () => now,
  )
  const ticket = (await tickets.create(blob + '/image.png', 'owner'))!,
    id = ticket.url.split('/').at(-1)!
  const response = (await tickets.open(id, 'GET'))!
  assert.match(response.headers.get('content-security-policy')!, /sandbox;/u)
  assert.equal(response.headers.get('x-frame-options'), null)
  await response.body?.cancel()
  now = ticket.expiresAt
  assert.equal(await tickets.open(id, 'GET'), undefined)
  active = false
  assert.equal(await tickets.create(blob + '/image.png', 'owner'), undefined)
})

test('file ticket ranges seek directly while HEAD and invalid ranges read no file bytes', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'canvas-seek-')),
    store = new Store(join(directory, 'state.db'))
  const assets = new AssetStore(directory, store)
  store.access.addSession('owner')
  t.after(async () => {
    await assets.close()
    store.close()
    await rm(directory, { recursive: true, force: true })
  })
  const note = createTestNote(store)
  const bytes = Buffer.alloc(2 * 1024 * 1024 + 17, 0x5a),
    upload = await assets.begin({ filename: 'large.bin', size: bytes.length })
  await upload.write(bytes)
  const asset = await upload.complete({ noteId: note.id })
  const opened: ReadStream[] = []
  const read = assets.readBlob.bind(assets)
  assets.readBlob = async (hash, size, range) => {
    const stream = await read(hash, size, range)
    if (stream) opened.push(stream as ReadStream)
    return stream
  }
  /** How much of the file on disk `act` read. */
  const bytesRead = async (act: () => Promise<unknown>) => {
    opened.length = 0
    await act()
    return opened.reduce((total, stream) => total + stream.bytesRead, 0)
  }
  const app = createApp(
    store,
    { username: 'fixture', passwordHash: 'unused' },
    {} as TerminalManager,
    { assets },
  )
  let url = ''
  const issued = await bytesRead(async () => {
    const response = await app.request('http://fixture/api/media-tickets', {
      method: 'POST',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: blobUrl(asset) }),
    })
    url = (await response.json()).url
  })
  assert.equal(issued, 0)
  const get = (range?: string, method = 'GET') =>
    app.request(`http://fixture${url}`, { method, headers: range ? { Range: range } : undefined })
  for (const [range, start, end] of [
    ['bytes=-11', bytes.length - 11, bytes.length],
    ['bytes=1700000-1700031', 1700000, 1700032],
  ] as const) {
    const read = await bytesRead(async () => {
      const response = await get(range)
      assert.equal(response.status, 206)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(start, end))
    })
    assert.equal(read, end - start)
  }
  for (const [method, range, status] of [
    ['HEAD', undefined, 200],
    ['HEAD', 'bytes=-11', 206],
    ['GET', 'bytes=9999999-', 416],
  ] as const) {
    const read = await bytesRead(async () => {
      const response = await get(range, method)
      assert.equal(response.status, status)
      assert.equal(await response.text(), '')
    })
    assert.equal(read, 0)
  }
  const cancelled = await get('bytes=1700000-')
  const stream = opened.at(-1)!
  await cancelled.body!.cancel()
  await sleep(20)
  assert.equal(stream.destroyed, true, 'cancellation closes the selected file stream')
  assert(stream.bytesRead < bytes.length - 1700000)
  store.access.removeSession('owner')
  assert.equal(await bytesRead(async () => assert.equal((await get('bytes=-11')).status, 404)), 0)
})

test('range open drops its late stream when session or ticket expires while seeking', async () => {
  for (const revoke of ['session', 'ticket'] as const) {
    let active = true,
      now = 1000
    const { promise, resolve: settle } = Promise.withResolvers<Readable>()
    const tickets = new MediaTickets(
      () => active,
      async () => ({
        body: Readable.from(['fixture']),
        headers: { 'Content-Length': '7' },
        readRange: () => promise,
      }),
      new Set(),
      () => now,
    )
    const ticket = (await tickets.create(blob + '/fixture', 'owner'))!,
      id = ticket.url.split('/').at(-1)!
    const pending = tickets.open(id, 'GET', 'bytes=-2')
    await Promise.resolve()
    await Promise.resolve()
    if (revoke === 'session') active = false
    else now = ticket.expiresAt
    const stream = Readable.from(['re'])
    settle(stream)
    assert.equal(await pending, undefined)
    assert.equal(stream.destroyed, true)
  }
})
