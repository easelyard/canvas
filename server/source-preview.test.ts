import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { getRequestListener } from '@hono/node-server'
import { AssetStore } from './assets.ts'
import { createApp } from './app.ts'
import { CaptureService } from './capture.ts'
import { OpenDownloadService } from './open-download.ts'
import { SourcePreviewService } from './source-preview.ts'
import { Store, connectionKey, type Canvas, type FileOrigin, type Connection } from './state.ts'
import type { TerminalManager } from './terminals.ts'
import { testCli } from '../cli/test-cli.ts'
import { Readable } from 'node:stream'

async function fixture(t: TestContext, idleTtlMs?: number) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-source-preview-'))
  const store = new Store(join(root, 'canvas.db')),
    assets = new AssetStore(root, store)
  store.addSession('owner')
  store.addSession('other')
  const connection: Connection = {
    id: randomUUID(),
    name: 'Preview fixture',
    transport: 'local',
  }
  store.put('connection', connection)
  const captures = new CaptureService(store)
  const previews = new SourcePreviewService(store, captures, idleTtlMs)
  const runtime = store.createRuntime({
    connectionId: connection.id,
    name: 'Herdr',
    runtime: 'herdr',
  })
  const downloads = new OpenDownloadService({
    deployCli: testCli,
    createUpload: (metadata) => assets.begin(metadata),
    readTemporary: (id, range) => assets.readTemporary(id, range),
    prepare: async () => {
      throw new Error('Not used by file previews')
    },
    resources: async () => {
      throw new Error('Not used by file previews')
    },
    recipient: async () => undefined,
  })
  const app = createApp(
    store,
    { username: 'fixture', passwordHash: 'unused' },
    {
      notifications: { subscribe: () => ({ [Symbol.dispose]() {} }) },
    } as unknown as TerminalManager,
    {
      assets,
      previewFile: (ticket, session, base) => {
        const id = downloads.stagedAssetId(ticket, session)
        return previews.open(id ? assets.temporaryAsset(id)?.origin : undefined, session, base)
      },
      previewOrigin: (origin, session, base) => previews.open(origin, session, base),
    },
  )
  const listener = getRequestListener(app.fetch)
  const server = createServer((req, res) => {
    if (!captures.handle(req, res)) void listener(req, res)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}`
  const site = join(root, 'site')
  await mkdir(site)
  const file = join(site, '演示 (one).html')
  await writeFile(file, '<link rel="stylesheet" href="style.css"><h1>Original preview</h1>')
  await writeFile(join(site, 'style.css'), 'body { color: green }')
  await writeFile(join(root, 'outside.txt'), 'outside')
  await symlink(join(root, 'outside.txt'), join(site, 'escape.txt'))
  const canvas = store.put<Canvas>('canvas', { id: randomUUID(), name: 'Fixture', nodes: [] })
  const origin: FileOrigin = {
    connectionId: connection.id,
    sourceKey: connectionKey(connection),
    path: file,
  }
  const name = '演示 (one).html'
  /** A staged download, or an Asset, of a copy whose original is `file` (when it has an origin). */
  async function asset(temporary = false, includeOrigin = true) {
    if (temporary) {
      const upload = await assets.begin({ filename: name, size: 4 })
      await upload.write(Buffer.from('copy'))
      const staged = await upload.complete({
        staged: {
          kind: 'cli',
          runtimeId: runtime.id,
          windowId: 'window',
          connection: 'S',
        },
        ...(includeOrigin ? { origin } : {}),
      })
      const id = downloads.registerStaged(staged.id, 'owner')
      return { id, sourcePreview: !!staged.sourcePreview, endpoint: `/api/downloads/${id}/preview` }
    }
    const { hash } = await assets.receive(Readable.from([Buffer.from('copy')]), 4)
    const kept = store.assets.create({
      provenance: { kind: 'cli' },
      files: [
        {
          path: name,
          hash,
          ...(includeOrigin
            ? {
                origin: {
                  connectionId: connection.id,
                  sourceKey: connectionKey(connection),
                  path: file,
                },
              }
            : {}),
        },
      ],
    })
    return {
      id: kept.id,
      sourcePreview: !!kept.files[0]!.current.sourcePreview,
      endpoint: `/api/assets/${kept.id}/preview`,
    }
  }
  const request = (
    endpoint: string,
    body: unknown = endpoint.startsWith('/api/assets/')
      ? { apiBase: base, path: name }
      : { apiBase: base },
    session = 'owner',
    extraHeaders = {},
  ) =>
    fetch(base + endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session}`,
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    })
  t.after(async () => {
    await previews.close()
    await captures.close()
    await downloads.closeAll()
    await assets.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  return {
    root,
    site,
    file,
    name,
    store,
    connection,
    captures,
    previews,
    assets,
    origin,
    canvas,
    base,
    asset,
    request,
  }
}

test('HTML connection preview serves the original directory through capture and reuses one owned process', async (t) => {
  const f = await fixture(t),
    opened = await f.asset()
  assert.equal(opened.sourcePreview, true)
  assert.deepEqual(f.store.assets.file(opened.id, f.name)?.origin, f.origin)
  assert(
    !JSON.stringify(f.store.snapshot()).includes(f.file),
    'connection paths never enter shared state',
  )
  const [first, second] = await Promise.all([
    f.request(opened.endpoint),
    f.request(opened.endpoint),
  ])
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  const preview = (await first.json()) as { id: string; url: string }
  assert.deepEqual(await second.json(), preview)
  const page = await fetch(preview.url)
  assert.match(
    await page.text(),
    /Original preview/u,
    'uses the original file, not the uploaded copy',
  )
  assert.equal(
    await (await fetch(new URL('style.css', preview.url))).text(),
    'body { color: green }',
  )
  assert.equal(
    (await fetch(new URL('escape.txt', preview.url))).status,
    404,
    'symlinks cannot expose files outside the preview root',
  )
  assert.equal(f.captures.stop(preview.id, 'other'), false)
  assert.equal(f.captures.stop(preview.id, 'owner'), true)
  assert.equal((await fetch(preview.url)).status, 404)
  const homeRelative = await f.previews.open(
    { ...f.origin, path: '~/' + relative(homedir(), f.file) },
    'owner',
    f.base,
  )
  assert.match(
    await (await fetch(homeRelative.url)).text(),
    /Original preview/u,
    'scanner home paths resolve on the connection machine',
  )
})

test('preview requires server-side provenance, connection identity and an authenticated ticket owner', async (t) => {
  const f = await fixture(t),
    missing = await f.asset(false, false),
    temporary = await f.asset(true)
  assert.equal((await f.request(missing.endpoint)).status, 404)
  assert.equal((await f.request(temporary.endpoint, undefined, 'other')).status, 404)
  assert.equal((await f.request(temporary.endpoint, undefined, 'missing')).status, 401)
  assert.equal((await f.request(temporary.endpoint, { apiBase: f.base, path: f.file })).status, 400)
  assert.equal(
    (await f.request(temporary.endpoint, { apiBase: `${f.base}/different/` })).status,
    400,
  )
  const started = await f.request(temporary.endpoint)
  assert.equal(started.status, 200)
  const preview = (await started.json()) as { url: string }
  f.store.put('connection', {
    ...f.connection,
    transport: 'ssh',
    target: 'changed.invalid',
  })
  assert.equal((await fetch(preview.url)).status, 404)
  assert.equal((await f.request(temporary.endpoint)).status, 404)
})

test('preview detects removed originals, expires on sign-out, and removes durable provenance with the final file reference', async (t) => {
  const f = await fixture(t),
    opened = await f.asset()
  const started = await f.request(opened.endpoint)
  assert.equal(started.status, 200)
  const preview = (await started.json()) as { url: string }
  f.store.removeSession('owner')
  assert.equal((await fetch(preview.url)).status, 404)
  f.store.addSession('owner')
  await rm(f.file)
  assert.equal((await f.request(opened.endpoint)).status, 502)
  f.store.assets.removeFiles(opened.id)
  assert.equal(f.store.assets.file(opened.id, f.name), undefined, 'the origin goes with its Asset')
})

test('only browser previews expire after idle time, and successful access extends their lifetime', async (t) => {
  const f = await fixture(t, 1000)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const now = Date.now(),
    preview = await f.previews.open(f.origin, 'owner', f.base)
  const ordinary = f.captures.prepareCapture(f.connection, {
    publicBase: f.base,
    session: 'owner',
    port: 12345,
    windowId: 'window',
  })
  await ordinary.ready()
  t.mock.timers.setTime(now + 800)
  assert.equal((await fetch(preview.url)).status, 200)
  t.mock.timers.setTime(now + 1200)
  f.store.emit('change')
  assert.equal((await fetch(preview.url)).status, 200, 'access renewed the idle lease')
  t.mock.timers.setTime(now + 2300)
  f.store.emit('change')
  assert.equal((await fetch(preview.url)).status, 404)
  await ordinary.ready()
})
