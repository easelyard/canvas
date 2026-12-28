import { setTimeout as sleep } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { duplexPair, Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { scanContent } from '../shared/content-candidates.ts'
import { cellWidth } from './ghostty/module.ts'
import { readConnectionFile, regularConnectionFiles } from './connection-files.ts'
import { WindowFileService, type WindowFileOptions } from './window-files.ts'
import { DownloadService } from './downloads.ts'
import type { Connection } from './model.ts'
import { Store } from './state.ts'
import { AssetStore } from './assets.ts'
import type { ContentPane, PaneMap, WindowContentOpen } from '../shared/window-content.ts'
import { blobFile, partials } from './test-blobs.ts'
import type { AssetView } from '../shared/assets.ts'
import { createTestConnection, createTestRuntime } from './test-runtime.ts'
import { setMachines, type Machines } from './machine.ts'
import { readFileTo, regularFiles } from '../cli/internal/files.ts'
import type { MachineRequest, StreamRequest } from '../shared/connect.ts'
import { testApp } from './test-app.ts'

/**
 * The machine behind a connection on this host: the file metadata check and the one file stream
 * the window file service asks for, answered from the real filesystem as `canvas connect` does.
 */
function localMachine() {
  setMachines({
    request: async (_connection: Connection, request: MachineRequest) => {
      if (request.operation === 'check-files') return regularFiles(request.candidates)
      throw new Error(`Unexpected machine request: ${request.operation}`)
    },
    stream: async (_connection: Connection, request: StreamRequest) => {
      if (request.kind !== 'file') throw new Error(`Unexpected machine stream: ${request.kind}`)
      const [server, host] = duplexPair()
      void readFileTo(request.path, host)
        .then(() => host.end())
        .catch((error: Error) => host.end(JSON.stringify({ error: error.message }) + '\n'))
      return server
    },
  } as unknown as Machines)
}

async function fixture(
  t: TestContext,
  options: {
    readFile?: WindowFileOptions['readFile']
    paneMap?: () => Promise<PaneMap | undefined>
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-content-'))
  await writeFile(join(root, 'report.txt'), 'fixture file\n')
  const store = new Store(join(root, 'canvas.db')),
    assets = new AssetStore(root, store)
  const connection = createTestConnection(store)
  const runtime = createTestRuntime(store, connection)
  store.access.addSession('first-session')
  store.access.addSession('other-session')
  const terminalId = store.directory.register(runtime.id, 'space', 'window', 'Build')
  const downloads = new DownloadService(assets)
  localMachine()
  let reads = 0
  const service = new WindowFileService({
    store,
    assets,
    terminals: { windowName: (id) => (terminalId === id ? 'Build' : undefined) },
    downloads,
    readFile: (connection, path, signal) => {
      reads++
      return (options.readFile ?? readConnectionFile)(connection, path, signal)
    },
  })
  const app = testApp(store, {
    assets,
    downloads,
    windowFiles: service,
    terminals: {
      paneMap: async (id: string) => {
        const result = await options.paneMap?.()
        return store.directory.find(id) ? result : undefined
      },
    },
  })
  const call = (path: string, body: unknown = {}, session = 'first-session') =>
    app.request(`http://canvas.test${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Host: 'canvas.test',
        Origin: 'http://canvas.test',
        Authorization: `Bearer ${session}`,
      },
      body: JSON.stringify(body),
    })
  const windowPath = `/api/terminals/${terminalId}`
  const open = (path: string, body: object = {}, session = 'first-session') =>
    call(`${windowPath}/files/open`, { path, ...body }, session)
  t.after(async () => {
    service.close()
    downloads.close()
    await assets.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  return {
    root,
    store,
    connection,
    runtime,
    terminalId,
    assets,
    downloads,
    service,
    app,
    call,
    open,
    windowPath,
    reads: () => reads,
  }
}

/** The files of `/work` a browser shows for a pane, when the connection holds only `files`. */
async function shownFiles(content: Partial<ContentPane>, files: string[]) {
  const pane = { id: 'pane', name: 'pane', cwd: '/work', lines: [], links: [], ...content }
  const held = new Set(files.map((file) => `/work/${file}`))
  const scan = await scanContent(
    [pane],
    cellWidth,
    async (paths) => new Map(paths.filter((path) => held.has(path)).map((path) => [path, path])),
  )
  return scan.panes.flatMap(({ items }) =>
    items.flatMap((item) => (item.kind === 'file' ? [item.path!.replace('/work/', '')] : [])),
  )
}
const longName = `${'long-'.repeat(28)}演示（完整）.mp4`
const hanging = '    file:///work/tour/legacy-dialogs/mobile-connection.png'
/** `files` are what the connection holds; all of them are shown unless `shown` says which. */
const wraps: Array<
  Partial<ContentPane> & { name: string; files: string[]; shown?: string[]; edge?: boolean }
> = [
  {
    name: 'full-width text that reaches the pane edge',
    lines: ['  dist/运维产品功能说明_机器场景.m', '  d'],
    edge: true,
    files: ['dist/运维产品功能说明_机器场景.md'],
  },
  {
    name: 'slash and hyphen ends, never dropping the hyphen',
    lines: ['Viewed image /work/', 'dist/demo/official-', 'app.png'],
    files: ['dist/demo/official-app.png', 'dist/demo/officialapp.png'],
    shown: ['dist/demo/official-app.png'],
  },
  {
    name: 'brackets inside names',
    lines: ['captures(1)/', 'set[2]/', '选图（最终）/official-', '(app)[3].png'],
    files: ['captures(1)/set[2]/选图（最终）/official-(app)[3].png'],
  },
  {
    name: 'parenthesized paths after other parentheses',
    lines: ['  • 教学视频（2分53秒） (dist/查询', '    与统计_演示.mp4)'],
    files: ['dist/查询与统计_演示.mp4'],
  },
  {
    name: 'balanced half-width and full-width parentheses',
    lines: ['视频（docs/报告(最终).mp4）', '[Video](docs/报告(第二版（完', '  整）).mp4)'],
    files: ['docs/报告(最终).mp4', 'docs/报告(第二版（完整）).mp4'],
  },
  {
    name: 'many rows',
    lines: `Video (docs/${longName})`.match(/.{1,16}/gu)!,
    files: [`docs/${longName}`],
  },
  {
    name: 'spaces in a Markdown destination',
    lines: ['> [Video](docs/video demo.', '>   mp4)'],
    files: ['docs/video demo.mp4', 'docs/videodemo.mp4'],
    shown: ['docs/video demo.mp4'],
  },
  {
    name: 'Markdown decoration',
    lines: ['> **docs/加粗说明.m', '> d**'],
    edge: true,
    files: ['docs/加粗说明.md'],
  },
  {
    name: 'application indentation short of the edge',
    lines: ['  adb install -r /work/lite-cli', '                 ent/app-v3.0.1.apk'],
    columns: 120,
    files: ['lite-client/app-v3.0.1.apk'],
  },
  {
    name: 'a versioned name in a table cell, with a note after it',
    lines: ['file │ 路径: client-v3.0.1', '     │ -lite(1).apk (2.1 MB, ready)'],
    columns: 120,
    files: ['client-v3.0.1-lite(1).apk'],
  },
  {
    name: 'a file URL under a hanging indent',
    lines: [hanging.slice(0, 40), '    ' + hanging.slice(40)],
    columns: 40,
    files: ['tour/legacy-dialogs/mobile-connection.png'],
  },
  {
    name: 'one file for two readings of the break',
    lines: ['Image (docs/real', ' name.png)'],
    files: ['docs/real name.png'],
  },
  {
    name: 'nothing when both readings of the break exist',
    lines: ['Image (docs/real', ' name.png)'],
    files: ['docs/real name.png', 'docs/realname.png'],
    shown: [],
  },
  {
    name: 'nothing when the joined path does not exist',
    lines: ['Viewed image /work/', 'official-', 'app.png'],
    files: ['officialapp.png'],
    shown: [],
  },
  {
    name: 'no separate files or table records',
    lines: ['  report.md', '  other.md', '│ a │ x-v1.0.1  │', '│ b │ -lite.apk │'],
    columns: 120,
    files: ['report.md', 'other.md', 'report.mdother.md', 'x-v1.0.1-lite.apk'],
    shown: ['report.md', 'other.md'],
  },
]
for (const { name, files, shown = files, edge, ...content } of wraps)
  test(`a wrapped path joins ${name}`, async () => {
    if (edge) content.columns = cellWidth(content.lines![0]!)
    assert.deepEqual(await shownFiles(content, files), shown)
  })

test('an @ reference names the literal file first, then the file without the @', async () => {
  assert.deepEqual(
    await shownFiles({ lines: ['@docs/file.md @report.md @README @missing.md a@example.test'] }, [
      'docs/file.md',
      '@report.md',
      'report.md',
      'README',
    ]),
    ['docs/file.md', '@report.md', 'README'],
  )
})

test('file URLs ignore hosts and fragments, decode names and shed surrounding punctuation', async () => {
  const encoded = encodeURIComponent('带 空格.txt')
  assert.deepEqual(
    await shownFiles(
      {
        lines: [
          `看这里（file:///work/${encoded}）， 以及 file://localhost/work/code.ts#L10。`,
          '[report](FILE:///work/report.txt), file:///work/code.ts:12:3',
          'file:///work/%E0%A4%A file:relative.txt file://',
        ],
        links: [
          { label: 'Linked', url: 'file://other-host/work/linked%20name.md#L1' },
          { label: 'Not a reference', url: 'file:///work/@code.ts' },
        ],
      },
      ['linked name.md', '带 空格.txt', 'code.ts', 'report.txt'],
    ),
    ['linked name.md', '带 空格.txt', 'code.ts', 'report.txt'],
  )
})

test('a failed file check keeps the links and marks the scan incomplete', async () => {
  const lines = ['./report.txt', 'https://example.test/download']
  const scan = await scanContent(
    [{ id: 'pane', name: 'pane', cwd: '/work', lines, links: [] }],
    cellWidth,
    async () => {
      throw new Error('Connection unavailable')
    },
  )
  assert.equal(scan.incomplete, true)
  assert.deepEqual(
    scan.panes[0]!.items.map((item) => item.kind),
    ['link'],
  )
})

test('file checks and opens authenticate, check only metadata and stage downloads per session', async (t) => {
  const f = await fixture(t),
    path = join(f.root, 'report.txt'),
    check = `${f.windowPath}/files/check`
  assert.equal((await f.call(check, { paths: [path] }, 'missing')).status, 401)
  assert.equal((await f.call(check, { paths: ['relative.txt'] })).status, 400)
  assert.equal((await f.call(check, { paths: ['/tmp/a\nb'] })).status, 400)
  assert.equal((await f.call(check, { paths: ['~/missing.txt', 'C:/missing.txt'] })).status, 200)
  assert.equal((await f.call(check, { paths: [] })).status, 400)
  const checked = await f.call(check, { paths: [path, join(f.root, 'missing.txt')] })
  assert.deepEqual(await checked.json(), { files: { [path]: path } })
  assert.equal((await f.open(path, {}, 'missing')).status, 401)
  assert.equal((await f.open('relative.txt')).status, 400)
  assert.equal((await f.open(path, { extra: true })).status, 400)
  assert.equal(f.reads(), 0)
  const response = await f.open(path)
  assert.equal(response.status, 200)
  const opened = (await response.json()) as WindowContentOpen
  assert.equal(f.reads(), 1)
  assert.equal(opened.originPreview, true)
  assert.equal(f.downloads.staged(opened.id, 'first-session')?.origin?.path, path)
  const download = (session: string) =>
    f.app.request(`http://canvas.test${opened.url}`, {
      headers: { Authorization: `Bearer ${session}` },
    })
  assert.equal(await (await download('first-session')).text(), 'fixture file\n')
  assert.equal((await download('other-session')).status, 404)
})

test('the pane map route authenticates and names an unpainted window', async (t) => {
  let map: PaneMap | undefined = {
    layout: randomUUID(),
    cols: 80,
    rows: 24,
    panes: [{ id: 'a', name: 'A', rect: { x: 0, y: 0, width: 80, height: 24 } }],
  }
  const f = await fixture(t, { paneMap: async () => map })
  const read = (session = 'first-session', terminalId = f.terminalId) =>
    f.app.request(`http://canvas.test/api/terminals/${terminalId}/pane-map`, {
      headers: { Authorization: `Bearer ${session}` },
    })
  assert.equal((await read('missing')).status, 401)
  const response = await read()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), map)
  map = undefined
  assert.equal((await read()).status, 409)
  assert.equal((await read('first-session', randomUUID())).status, 400)
})

test('a pending pane map is refused after logout or a changed connection', async (t) => {
  for (const cause of ['logout', 'connection'] as const)
    await t.test(cause, async (t) => {
      const { promise: pending, resolve: release } = Promise.withResolvers<void>()
      const f = await fixture(t, {
        paneMap: async () => {
          await pending
          return { layout: randomUUID(), cols: 1, rows: 1, panes: [] }
        },
      })
      const response = f.app.request(`http://canvas.test${f.windowPath}/pane-map`, {
        headers: { Authorization: 'Bearer first-session' },
      })
      await sleep(10)
      if (cause === 'logout') f.store.access.removeSession('first-session')
      else f.store.saveConnection({ ...f.connection, transport: 'ssh', target: 'changed.invalid' })
      release()
      assert.equal((await response).status, cause === 'logout' ? 401 : 409)
    })
})

test('scanned files saved as one Asset belong to their window and keep their origin and provenance', async (t) => {
  const f = await fixture(t)
  await writeFile(join(f.root, 'report.txt'), 'first report')
  await writeFile(join(f.root, 'chart.svg'), '<svg/>')
  const save = (body: object) => f.call(`${f.windowPath}/files/save`, body) as Promise<Response>
  assert.equal((await save({ paths: ['relative.txt'] })).status, 400)
  const saved = await save({ paths: [join(f.root, 'report.txt'), join(f.root, 'chart.svg')] })
  assert.equal(saved.status, 200)
  const asset = (await saved.json()) as AssetView
  assert.deepEqual(
    asset.files.map((file) => file.path),
    ['report.txt', 'chart.svg'],
  )
  assert.deepEqual([asset.runtimeId, asset.terminalId], [f.runtime.id, f.terminalId])
  // A save of several files records the scan and its names; each version keeps its own path.
  assert.deepEqual(asset.provenance, {
    kind: 'scan',
    connection: f.connection.name,
    window: 'Build',
  })
  assert.deepEqual(asset.files[0]!.current.provenance, {
    kind: 'scan',
    connection: f.connection.name,
    window: 'Build',
    path: join(f.root, 'report.txt'),
  })
  assert(
    asset.files.every((file) => file.current.originPreview),
    'each file keeps its origin',
  )
  assert.equal(
    f.store.assets.file(asset.id, 'report.txt')?.origin?.path,
    join(f.root, 'report.txt'),
  )
  await writeFile(join(f.root, 'report.txt'), 'second report')
  const conflict = await save({ paths: [join(f.root, 'report.txt')], to: asset.id })
  assert.equal(conflict.status, 409)
  assert.deepEqual((await conflict.json()).paths, ['report.txt'])
  const replaced = await save({ paths: [join(f.root, 'report.txt')], to: asset.id, replace: true })
  const report = ((await replaced.json()) as AssetView).files.find(
    (file) => file.path === 'report.txt',
  )!
  assert.deepEqual(
    report.versions.map((version) => version.version),
    [2, 1],
  )
  assert.equal(await readFile(blobFile(f.root, report.current.hash), 'utf8'), 'second report')

  // Files of one name keep the folders that tell them apart.
  for (const folder of ['site/a', 'site/b']) {
    await mkdir(join(f.root, folder), { recursive: true })
    await writeFile(join(f.root, folder, 'index.html'), folder)
  }
  const pages = ['site/a/index.html', 'site/b/index.html', 'chart.svg']
  const site = await save({ paths: pages.map((path) => join(f.root, path)) })
  assert.deepEqual(
    ((await site.json()) as AssetView).files.map((file) => file.path),
    ['a/index.html', 'b/index.html', 'chart.svg'],
  )
})

test('a staged preview becomes an Asset of its terminal, or joins an existing one', async (t) => {
  const f = await fixture(t)
  await writeFile(join(f.root, 'report.txt'), 'preview content')
  const opened = (await (await f.open(join(f.root, 'report.txt'))).json()) as WindowContentOpen
  const keep = (body: object = {}, session?: string) =>
    f.call(`/api/downloads/${opened.id}/asset`, body, session) as Promise<Response>
  assert.equal((await keep({}, 'other-session')).status, 404, 'a preview belongs to its session')
  const kept = await keep()
  assert.equal(kept.status, 201)
  const asset = (await kept.json()) as AssetView
  assert.deepEqual(
    [asset.runtimeId, asset.terminalId, asset.files[0]!.path],
    [f.runtime.id, f.terminalId, 'report.txt'],
  )
  // A file a scan opened is a scan's, wherever it is kept from.
  assert.deepEqual(asset.provenance, {
    kind: 'scan',
    connection: f.connection.name,
    window: 'Build',
    path: join(f.root, 'report.txt'),
  })
  assert.equal((await keep({ to: asset.id })).status, 409)
  assert.equal(
    (await keep({ to: asset.id, replace: true })).status,
    200,
    'identical content changes nothing',
  )
  assert.equal(f.store.assets.get(asset.id)!.files[0]!.versions.length, 1)
})

test('files of one name on different drives or below home are told apart in one Asset', async (t) => {
  const f = await fixture(t, {
    readFile: async (_source, path) => ({
      filename: 'x.txt',
      size: Buffer.byteLength(path),
      chunks: Readable.from([Buffer.from(path)]),
      close: async () => {},
    }),
  })
  const paths = ['C:/x.txt', 'D:/x.txt', '~/x.txt', '/a/x.txt']
  const saved = await f.call(`${f.windowPath}/files/save`, { paths })
  assert.equal(saved.status, 200)
  assert.deepEqual(
    ((await saved.json()) as AssetView).files.map((file) => file.path),
    ['C/x.txt', 'D/x.txt', '~/x.txt', 'a/x.txt'],
  )
})

test('connection file reader streams exact binary bytes and treats names literally', async (t) => {
  const f = await fixture(t),
    bytes = Buffer.alloc(256 * 1024 + 37)
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251
  const path = join(f.root, 'literal "quotes" $(nothing) 中文.bin')
  await writeFile(path, bytes)
  const file = await readConnectionFile(f.connection, path, new AbortController().signal)
  const chunks: Buffer[] = []
  for await (const chunk of file.chunks) {
    assert(chunk.byteLength <= 64 * 1024)
    chunks.push(Buffer.from(chunk))
  }
  assert.equal(file.filename, 'literal "quotes" $(nothing) 中文.bin')
  assert.equal(file.size, bytes.length)
  assert.deepEqual(Buffer.concat(chunks), bytes)
  await file.close()
})

test('connection file reader rejects directories and FIFOs without waiting for writers', async (t) => {
  const f = await fixture(t),
    fifo = join(f.root, 'pipe')
  execFileSync('mkfifo', [fifo])
  await assert.rejects(
    readConnectionFile(f.connection, f.root, new AbortController().signal),
    /regular file/,
  )
  await assert.rejects(
    readConnectionFile(f.connection, fifo, new AbortController().signal),
    /regular file/,
  )
})

test('a file check follows line locations and drops what is no regular file', async (t) => {
  const f = await fixture(t),
    path = (name: string) => join(f.root, name),
    literal = path('literal "quotes" $(nothing) 中文.bin')
  execFileSync('mkfifo', [path('pipe')])
  for (const file of [literal, path('literal.txt'), path('literal.txt:12')])
    await writeFile(file, 'fixture')
  const check = (paths: string[], signal = new AbortController().signal) =>
    regularConnectionFiles(f.connection, paths, signal)
  assert.deepEqual(
    await check([
      literal,
      path('report.txt'),
      path('report.txt:12:45'),
      path('report.txt#L3'),
      path('literal.txt:12'),
      f.root,
      path('pipe'),
      '/dev/null',
      path('missing.txt'),
    ]),
    new Map([
      [literal, literal],
      [path('report.txt'), path('report.txt')],
      [path('report.txt:12:45'), path('report.txt')],
      [path('report.txt#L3'), path('report.txt')],
      [path('literal.txt:12'), path('literal.txt:12')],
    ]),
  )
  await assert.rejects(check([literal], AbortSignal.abort()))
})

test('a request, session or connection that ends aborts its file transfer and leaves no partial', async (t) => {
  for (const cause of ['request', 'logout', 'connection'] as const)
    await t.test(cause, async (t) => {
      const { promise: ready, resolve: started } = Promise.withResolvers<void>()
      const f = await fixture(t, {
        readFile: async (_source, _path, signal) => ({
          filename: 'report.txt',
          size: 20,
          chunks: (async function* () {
            yield Buffer.from('partial')
            started()
            if (!signal.aborted) await once(signal, 'abort')
            signal.throwIfAborted()
          })(),
          close: async () => {},
        }),
      })
      const controller = new AbortController()
      const pending = f.service.open(
        f.terminalId,
        join(f.root, 'report.txt'),
        'first-session',
        controller.signal,
      )
      await ready
      if (cause === 'request') controller.abort()
      else if (cause === 'logout') f.store.access.removeSession('first-session')
      else f.store.saveConnection({ ...f.connection, transport: 'ssh', target: 'changed.invalid' })
      await assert.rejects(pending)
      assert.deepEqual(await partials(f.root), [])
    })
})
