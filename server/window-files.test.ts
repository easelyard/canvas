import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { duplexPair, Writable } from 'node:stream'
import { tmpdir } from 'node:os'
import { contentCandidates, scanContent } from '../shared/content-candidates.ts'
import { cellWidth } from './ghostty/module.ts'
import { readSourceFile, regularSourceFiles } from './source-file.ts'
import { WindowFileService, type WindowFileOptions } from './window-files.ts'
import { OpenDownloadService } from './open-download.ts'
import {
  Store,
  connectionKey,
  type Canvas,
  type Connection,
  type Runtime,
  type RuntimeConnection,
} from './state.ts'
import { AssetStore } from './assets.ts'
import { createApp } from './app.ts'
import type { TerminalManager } from './terminals.ts'
import type { ContentPane, PaneMap, WindowContentOpen } from '../shared/window-content.ts'
import { blobFile, partials } from './test-blobs.ts'
import type { AssetView } from '../shared/assets.ts'
import { testCanvasId, testRuntimeId, testConnectionId } from './test-ids.ts'
import { connectionRuntime } from './state.ts'
import { setMachines, type Machines } from './machine.ts'
import { readFileTo, regularFiles } from '../cli/internal/files.ts'
import type { MachineRequest, StreamRequest } from '../shared/connect.ts'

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
      // A pipe retains written chunks until read; `readFileTo` reuses one read buffer, so the
      // machine's side copies each chunk as a socket would.
      const sink = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          host.write(Buffer.from(chunk), callback)
        },
      })
      void readFileTo(request.path, sink)
        .then(() => host.end())
        .catch((error: Error) => host.end(JSON.stringify({ error: error.message }) + '\n'))
      return server
    },
  } as unknown as Machines)
}


function pane(lines: string[], cwd?: string, id = 'pane'): ContentPane {
  return { id, name: id, ...(cwd ? { cwd } : {}), lines, links: [] }
}

async function fixture(
  t: TestContext,
  readFileOverride?: WindowFileOptions['readFile'],
  regularFiles?: WindowFileOptions['regularFiles'],
  paneMap?: () => Promise<PaneMap | undefined>,
) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-content-'))
  await writeFile(join(root, 'report.txt'), 'fixture file\n')
  const store = new Store(join(root, 'canvas.db')),
    assets = new AssetStore(root, store)
  const connection: Connection = {
    id: testConnectionId(),
    name: 'Fixture',
    transport: 'local',
  }
  store.put('connection', connection)
  const runtime: Runtime = {
    id: testRuntimeId(),
    connectionId: connection.id,
    name: 'herdr',
    runtime: 'herdr',
  }
  store.put('runtime', runtime)
  const runtimeConnection: RuntimeConnection = connectionRuntime(connection, runtime)
  store.addSession('first-session')
  store.addSession('other-session')
  const canvas = store.put<Canvas>('canvas', {
    id: testCanvasId(),
    name: 'Files',
    nodes: [
      {
        id: 'anchor',
        type: 'terminal',
        runtimeId: runtime.id,
        spaceId: 'space',
        windowId: 'window',
        x: 10,
        y: 20,
        width: 480,
        height: 302,
      },
    ],
  })
  const downloads = new OpenDownloadService({
    createUpload: (input) => assets.begin(input),
    readTemporary: (id) => assets.readTemporary(id),
    resources: async () => {
      throw new Error('No remote scan requests')
    },
    runtimes: () => [],
    sockets: async () => [],
    recipient: async () => undefined,
  })
  localMachine()
  let content: ContentPane[] = [pane(['./report.txt', 'https://example.test/download'], root)]
  let reads = 0
  const service = new WindowFileService({
    store,
    assets,
    regularFiles,
    windowName: (runtimeId, windowId) =>
      runtimeId === runtime.id && windowId === 'window' ? 'Build' : undefined,
    registerStaged: (assetId, sessionId) => downloads.registerStaged(assetId, sessionId),
    readFile: (connection, path, signal) => {
      reads++
      return (readFileOverride || readSourceFile)(connection, path, signal)
    },
  })
  const app = createApp(
    store,
    { username: 'fixture', passwordHash: 'unused' },
    {
      paneMap: async (current: RuntimeConnection) => {
        const result = await paneMap?.()
        const latest = store.resolveRuntime(current.id)?.runtime
        return latest && connectionKey(latest) === connectionKey(current) ? result : undefined
      },
    } as unknown as TerminalManager,
    {
      windowFiles: service,
      assets,
      openDownload: (ticket, session) => downloads.open(ticket, session),
      stagedAssetId: (ticket, session) => downloads.stagedAssetId(ticket, session),
    },
  )
  const call = (
    path: string,
    body: unknown = {},
    session = 'first-session',
    signal?: AbortSignal,
  ) =>
    app.request(`http://canvas.test${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Host: 'canvas.test',
        Origin: 'http://canvas.test',
        Authorization: `Bearer ${session}`,
      },
      body: JSON.stringify(body),
      signal,
    })
  const windowPath = `/api/runtimes/${runtime.id}/spaces/space/windows/window`
  /** A browser's scan of `content`: candidates found locally, files checked on the connection. */
  const scan = () =>
    scanContent(content, cellWidth, async (paths) => {
      const response = await call(`${windowPath}/files/check`, { paths })
      if (response.status !== 200) throw new Error('Could not check connection files')
      return new Map(
        Object.entries(((await response.json()) as { files: Record<string, string> }).files),
      )
    })
  const open = (path: string, body: object = {}, session = 'first-session') =>
    call(`${windowPath}/files/open`, { path, ...body }, session)
  t.after(async () => {
    service.close()
    await downloads.closeAll()
    await assets.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  return {
    root,
    store,
    connection,
    runtime: runtimeConnection,
    canvas,
    assets,
    downloads,
    service,
    app,
    call,
    scan,
    open,
    windowPath,
    reads: () => reads,
    setContent: (value: ContentPane[]) => {
      content = value
    },
  }
}

test('full-width CJK path display joins a short extension tail and verifies the actual file', async (t) => {
  const f = await fixture(t)
  const relative = 'dist/AutoOps自动运维产品生产版功能说明_机器场景.md'
  await mkdir(join(f.root, 'dist'))
  await writeFile(join(f.root, relative), 'synthetic markdown')
  const first = `  ${relative.slice(0, -1)}`
  assert(cellWidth(first) > first.length, 'fixture includes full-width Chinese cells')
  f.setContent([{ ...pane([first, '  d'], f.root), columns: cellWidth(first) }])
  const scan = await f.scan()
  assert.deepEqual(
    scan.panes[0]!.items.filter((item) => item.kind === 'file').map((item) => item.path),
    [join(f.root, relative)],
  )
  f.setContent([
    {
      ...pane([first.replace('AutoOps', 'Missing'), '  d'], f.root),
      columns: cellWidth(first),
    },
  ])
  assert.deepEqual(
    (await f.scan()).panes,
    [],
    'a reconstructed path still requires an existing file',
  )
})

test('unquoted tool paths join slash and hyphen wraps across multiple hard lines and verify the exact file', async (t) => {
  const f = await fixture(t)
  const directory = 'dist/2026/11/02/image-demo/accepted-final'
  await mkdir(join(f.root, directory), { recursive: true })
  const path = join(f.root, directory, 'official-app.png')
  await writeFile(path, 'synthetic image')
  await writeFile(join(f.root, directory, 'officialapp.png'), 'different synthetic image')
  f.setContent([
    { ...pane([`Viewed image ${f.root}/`, `${directory}/official-`, 'app.png']), columns: 150 },
  ])
  assert.deepEqual(
    (await f.scan()).panes.flatMap((pane) =>
      pane.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
    ),
    [path],
  )
  await rm(path)
  assert.deepEqual(
    (await f.scan()).panes,
    [],
    'missing exact hyphenated file never falls back to a different filename',
  )
})

test('unquoted wrapped paths preserve bracketed names and do not infer a new working directory', async (t) => {
  const f = await fixture(t)
  const directory = 'captures(1)/set[2]/选图（最终）'
  await mkdir(join(f.root, directory), { recursive: true })
  const path = join(f.root, directory, 'official-(app)[3].png')
  await writeFile(path, 'synthetic image')
  f.setContent([
    pane(['captures(1)/', 'set[2]/', '选图（最终）/official-', '(app)[3].png'], f.root),
  ])
  assert.deepEqual(
    (await f.scan()).panes.flatMap((pane) =>
      pane.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
    ),
    [path],
  )
  f.setContent([
    pane(['cd /unrelated', 'captures(1)/', 'set[2]/', '选图（最终）/official-', '(app)[3].png']),
  ])
  assert.deepEqual(
    (await f.scan()).panes,
    [],
    'relative candidates require the native reported cwd, never a parsed cd',
  )
})

test('inline parenthesized video paths survive TUI hard wraps and retain their exact filename', async (t) => {
  const f = await fixture(t)
  const directory = 'dist/2026/11/02/layout-preview/tutorial'
  const relative = `${directory}/示例系统_查询与统计_中文演示.mp4`
  await mkdir(join(f.root, directory), { recursive: true })
  await writeFile(join(f.root, relative), 'synthetic video bytes')
  f.setContent([
    pane(
      [
        `  • 重新制作的中文教学视频（2分53秒，约7MB） (${directory}/示例系统_查询`,
        '    与统计_中文演示.mp4)',
      ],
      f.root,
    ),
  ])
  const scanned = await f.scan()
  assert.deepEqual(
    scanned.panes[0]!.items.filter((item) => item.kind === 'file').map((item) => [
      item.path,
      item.label,
    ]),
    [[join(f.root, relative), relative]],
  )
  await rm(join(f.root, relative))
  assert.deepEqual((await f.scan()).panes, [], 'a reconstructed missing file is never displayed')
})

test('wrapped Markdown destinations preserve interior spaces and authoritative OSC 8 labels', async (t) => {
  const f = await fixture(t)
  await mkdir(join(f.root, 'docs'))
  await writeFile(join(f.root, 'docs/video demo.mp4'), 'synthetic')
  await writeFile(join(f.root, 'docs/videodemo.mp4'), 'different file')
  const content = pane(['> [Video](docs/video demo.', '>   mp4)'], f.root)
  content.links = [{ label: 'Trusted title', url: `file://${f.root}/docs/video%20demo.mp4` }]
  f.setContent([content])
  assert.deepEqual(
    (await f.scan()).panes[0]!.items.filter((item) => item.kind === 'file').map((item) => [
      item.path,
      item.label,
    ]),
    [[join(f.root, 'docs/video demo.mp4'), 'Trusted title']],
  )
})

test('balanced half-width and full-width wrappers retain parentheses inside real filenames', async (t) => {
  const f = await fixture(t)
  await mkdir(join(f.root, 'docs'))
  const names = ['报告(最终).mp4', '报告（最终）.mp4', '报告(第二版（完整）).mp4']
  for (const name of names) await writeFile(join(f.root, 'docs', name), 'synthetic')
  f.setContent([
    pane(
      [
        `视频（docs/${names[0]}）`,
        'Video (docs/报告（最',
        '  终）.mp4)',
        '[Video](docs/报告(第二版（完',
        '  整）).mp4)',
      ],
      f.root,
    ),
  ])
  const files = (await f.scan()).panes[0]!.items.filter((item) => item.kind === 'file').map(
    (item) => item.path,
  )
  assert(names.every((name) => files.includes(join(f.root, 'docs', name))))
})

test('long explicitly wrapped paths are bounded by path size rather than a four-line cutoff', async (t) => {
  const f = await fixture(t)
  await mkdir(join(f.root, 'docs'))
  const name = `${'long-'.repeat(28)}演示（完整）.mp4`
  await writeFile(join(f.root, 'docs', name), 'synthetic')
  const chunks = name.match(/.{1,12}/gu)!
  assert(chunks.length > 5)
  f.setContent([
    pane(
      [
        `Video (docs/${chunks[0]}`,
        ...chunks.slice(1, -1).map((chunk) => `  ${chunk}`),
        `  ${chunks.at(-1)})`,
      ],
      f.root,
    ),
  ])
  assert(
    (await f.scan()).panes[0]!.items.some(
      (item) => item.kind === 'file' && item.path === join(f.root, 'docs', name),
    ),
  )
  const directory = 'docs/one/two/three/four/five/six'
  await mkdir(join(f.root, directory), { recursive: true })
  await writeFile(join(f.root, directory, 'report.mp4'), 'synthetic')
  f.setContent([
    pane(['Video（docs/one/', ' two/three', ' /four/', ' five/', ' six/', ' report.mp4）'], f.root),
  ])
  assert(
    (await f.scan()).panes[0]!.items.some(
      (item) => item.kind === 'file' && item.path === join(f.root, directory, 'report.mp4'),
    ),
  )
  const bounded = contentCandidates(
    [
      pane(
        Array.from({ length: 250 }, () => 'Video (docs/' + 'a'.repeat(8000)),
        f.root,
      ),
    ],
    cellWidth,
  )
  assert(bounded.truncated)
  assert(bounded.panes.flatMap((pane) => pane.items).length <= 200)
})

test('at-prefixed references use the literal filename first and never strip authoritative links', async (t) => {
  const f = await fixture(t)
  await mkdir(join(f.root, 'docs'))
  for (const name of ['docs/file.md', '@report.md', 'report.md', 'README', 'docs/a b(1).md'])
    await writeFile(join(f.root, name), 'synthetic')
  f.setContent([
    pane(
      ['@docs/file.md @report.md @README "@docs/a b(1).md" @missing.md user@example.test'],
      f.root,
    ),
  ])
  const scan = await f.scan()
  const files = scan.panes[0]!.items.flatMap((item) => (item.kind === 'file' ? [item.path] : []))
  assert(files.includes(join(f.root, 'docs/file.md')))
  assert(files.includes(join(f.root, '@report.md')))
  assert(!files.includes(join(f.root, 'report.md')), 'a real leading @ is preserved')
  assert(files.includes(join(f.root, 'README')))
  assert(files.includes(join(f.root, 'docs/a b(1).md')))
  const linked = pane([], f.root)
  linked.links = [{ label: 'Exact missing link', url: `file://${f.root}/@docs/file.md` }]
  f.setContent([linked])
  assert.deepEqual((await f.scan()).panes, [], 'OSC 8 targets never gain reference fallback')
  assert(!Object.hasOwn(scan, 'references'), 'fallback bookkeeping stays server-internal')
})

test('Markdown display decoration is removed from wrapped paths without consuming another filename', async (t) => {
  const f = await fixture(t)
  await mkdir(join(f.root, 'docs'))
  for (const name of ['引用说明.md', '加粗说明.md', 'list.md'])
    await writeFile(join(f.root, 'docs', name), 'synthetic')
  const quoted = '> - `docs/引用说明.m'
  const bold = '> **docs/加粗说明.m'
  f.setContent([
    { ...pane([quoted, '>   d`'], f.root, 'quote'), columns: cellWidth(quoted) },
    { ...pane([bold, '> d**'], f.root, 'bold'), columns: cellWidth(bold) },
    pane(['> 1. `docs/list.md`'], f.root, 'list'),
  ])
  const scan = await f.scan()
  assert.deepEqual(
    scan.panes.map((group) =>
      group.items.filter((item) => item.kind === 'file').map((item) => item.path),
    ),
    [
      [join(f.root, 'docs/引用说明.md')],
      [join(f.root, 'docs/加粗说明.md')],
      [join(f.root, 'docs/list.md')],
    ],
  )
})

test('path reconstruction preserves real spaces and OSC 8 targets instead of compacting filenames', async (t) => {
  const f = await fixture(t)
  await mkdir(join(f.root, 'docs'))
  for (const name of ['real name.md', 'realname.md', 'linked name.md', 'linkedname.md'])
    await writeFile(join(f.root, 'docs', name), 'synthetic')
  const first = '> `docs/real name.m'
  const content = {
    ...pane([first, '> d`'], f.root),
    columns: cellWidth(first),
    links: [{ label: 'Linked file', url: `file://${f.root}/docs/linked%20name.md` }],
  }
  f.setContent([content])
  const scan = await f.scan()
  assert.deepEqual(
    scan.panes[0]!.items.filter((item) => item.kind === 'file').map((item) => item.path),
    [join(f.root, 'docs/linked name.md'), join(f.root, 'docs/real name.md')],
  )
})

test('file checks and opens authenticate, check only metadata and stage downloads per session', async (t) => {
  const f = await fixture(t)
  const check = `${f.windowPath}/files/check`
  assert.equal((await f.call(check, { paths: ['/tmp/x.txt'] }, 'missing')).status, 401)
  assert.equal((await f.call(check, { paths: ['relative.txt'] })).status, 400)
  assert.equal((await f.call(check, { paths: [] })).status, 400)
  const scan = await f.scan()
  assert.equal(f.reads(), 0)
  assert(scan.panes[0]!.items.some((item) => item.kind === 'link'))
  const file = scan.panes[0]!.items.find((item) => item.kind === 'file')!
  assert(file.kind === 'file' && file.path)
  await writeFile(join(f.root, 'report.txt'), 'original\n')
  assert.equal((await f.open(file.path, {}, 'missing')).status, 401)
  assert.equal((await f.open('relative.txt')).status, 400)
  assert.equal((await f.open(file.path, { extra: true })).status, 400)
  assert.equal(f.reads(), 0)
  const response = await f.open(file.path)
  assert.equal(response.status, 200)
  const opened = (await response.json()) as WindowContentOpen
  assert.match(opened.url, /^\/api\/downloads\//u, 'an open is always a staged preview')
  assert.equal('preview' in opened, false)
  assert.equal(f.reads(), 1)
  assert.equal(opened.sourcePreview, true)
  const stagedId = f.downloads.stagedAssetId(opened.id, 'first-session')
  assert(stagedId)
  assert.equal(f.assets.temporaryAsset(stagedId)?.origin?.path, join(f.root, 'report.txt'))
  const download = await f.app.request(`http://canvas.test${opened.url}`, {
    headers: { Authorization: 'Bearer first-session' },
  })
  assert.equal(await download.text(), 'original\n')
  assert.equal(
    (
      await f.app.request(`http://canvas.test${opened.url}`, {
        headers: { Authorization: 'Bearer other-session' },
      })
    ).status,
    404,
  )
})

test('the pane map route authenticates, names an unpainted window and reads no files', async (t) => {
  let probes = 0,
    map: PaneMap | undefined = {
      layout: randomUUID(),
      cols: 80,
      rows: 24,
      panes: [{ id: 'a', name: 'A', rect: { x: 0, y: 0, width: 80, height: 24 } }],
    }
  const f = await fixture(
    t,
    undefined,
    async () => {
      probes++
      return new Map()
    },
    async () => map,
  )
  const read = (session = 'first-session', path = `${f.windowPath}/pane-map`) =>
    f.app.request(`http://canvas.test${path}`, { headers: { Authorization: `Bearer ${session}` } })
  assert.equal((await read('missing')).status, 401)
  const response = await read()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), map)
  assert.equal(probes, 0)
  assert.equal(f.reads(), 0)
  map = undefined
  assert.equal((await read()).status, 409)
  assert.equal(
    (await read('first-session', f.windowPath.replace(f.runtime.id, randomUUID()) + '/pane-map'))
      .status,
    400,
  )
})

test('a pending pane map is refused after logout or a changed connection', async (t) => {
  for (const cause of ['logout', 'connection'] as const)
    await t.test(cause, async (t) => {
      let release!: () => void
      const pending = new Promise<void>((resolve) => (release = resolve))
      const f = await fixture(t, undefined, undefined, async () => {
        await pending
        return { layout: randomUUID(), cols: 1, rows: 1, panes: [] }
      })
      const response = f.app.request(`http://canvas.test${f.windowPath}/pane-map`, {
        headers: { Authorization: 'Bearer first-session' },
      })
      await new Promise((resolve) => setTimeout(resolve, 10))
      if (cause === 'logout') f.store.removeSession('first-session')
      else
        f.store.put('connection', { ...f.connection, transport: 'ssh', target: 'changed.invalid' })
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
  assert.deepEqual([asset.runtimeId, asset.windowId], [f.runtime.id, 'window'])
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
    asset.files.every((file) => file.current.sourcePreview),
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
    [asset.runtimeId, asset.windowId, asset.files[0]!.path],
    [f.runtime.id, 'window', 'report.txt'],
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

test('file opens refuse a removed connection and a signed-out session', async (t) => {
  const f = await fixture(t)
  const path = join(f.root, 'report.txt')
  assert.equal(
    (await f.call(`${f.windowPath.replace(f.runtime.id, randomUUID())}/files/open`, { path }))
      .status,
    400,
  )
  f.store.removeSession('first-session')
  assert.equal((await f.open(path)).status, 401)
  assert.equal(f.reads(), 0)
})

test('connection file reader streams exact binary bytes and treats names literally', async (t) => {
  const f = await fixture(t),
    bytes = Buffer.alloc(256 * 1024 + 37)
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251
  const path = join(f.root, 'literal "quotes" $(nothing) 中文.bin')
  await writeFile(path, bytes)
  const file = await readSourceFile(f.connection, path, new AbortController().signal)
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
    readSourceFile(f.connection, f.root, new AbortController().signal),
    /regular file/,
  )
  await assert.rejects(
    readSourceFile(f.connection, fifo, new AbortController().signal),
    /regular file/,
  )
})

test('one metadata scan drops missing paths, directories, devices and FIFOs without reading bytes', async (t) => {
  const f = await fixture(t),
    fifo = join(f.root, 'pipe'),
    name = join(f.root, 'literal "quotes" $(nothing) 中文.bin')
  execFileSync('mkfifo', [fifo])
  await writeFile(name, 'literal file')
  const paths = [
    join(f.root, 'report.txt'),
    f.root,
    fifo,
    '/dev/null',
    join(f.root, 'missing.txt'),
    name,
  ]
  assert.deepEqual(
    await regularSourceFiles(f.connection, paths, new AbortController().signal),
    new Map([
      [paths[0], paths[0]],
      [name, name],
    ]),
  )
  const content = pane(
    [
      'commit/push status/diff/log 4/5 0/100 @path/to/file',
      './report.txt /dev/null ./missing.txt',
      `"${f.root}" "${fifo}"`,
    ],
    f.root,
  )
  content.links = [{ label: 'Exact file', url: `file://${encodeURI(name).replaceAll('"', '%22')}` }]
  f.setContent([content])
  const scan = await f.scan()
  assert.deepEqual(
    scan.panes[0]!.items.filter((item) => item.kind === 'file').map((item) => item.path),
    [name, paths[0]],
  )
  assert.equal(f.reads(), 0)
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(regularSourceFiles(f.connection, paths, aborted.signal))
})

test('OSC 8 file hostnames are metadata and paths are checked on the selected SSH connection', async (t) => {
  let checked = false
  const f = await fixture(t, undefined, async (connection, paths, signal) => {
    assert.equal(connection.transport, 'ssh')
    assert.equal(connection.target, 'configured-alias')
    checked = true
    return regularSourceFiles({ ...connection, transport: 'local' }, paths, signal)
  })
  f.store.put('connection', { ...f.connection, transport: 'ssh', target: 'configured-alias' })
  const content = pane([], f.root)
  content.links = [
    { label: 'Machine hostname', url: `file://actual-remote-host${f.root}/report.txt#L123` },
    { label: 'Missing file', url: `file://another-host${f.root}/not-present.txt` },
    { label: 'Device', url: 'file://actual-remote-host/dev/null' },
  ]
  f.setContent([content])
  const scan = await f.scan()
  assert(checked)
  assert.deepEqual(
    scan.panes[0]!.items.map((item) => item.kind === 'file' && item.path),
    [join(f.root, 'report.txt')],
  )
})

test('file locations fall back only when the exact path is absent and deduplicate matched files', async (t) => {
  const f = await fixture(t)
  await writeFile(join(f.root, 'column.ts'), 'fixture code')
  await writeFile(join(f.root, 'literal.txt'), 'base')
  await writeFile(join(f.root, 'literal.txt:12'), 'literal colon filename')
  await writeFile(join(f.root, 'literal.txt#L7'), 'literal hash filename')
  f.setContent([
    pane(
      [
        'report.txt:123 report.txt#L123 report.txt',
        'column.ts:12:45',
        'literal.txt:12 literal.txt#L7 missing.txt:20',
      ],
      f.root,
    ),
  ])
  const scan = await f.scan()
  assert.deepEqual(
    scan.panes[0]!.items.map((item) => item.kind === 'file' && item.path),
    [
      join(f.root, 'report.txt'),
      join(f.root, 'column.ts'),
      join(f.root, 'literal.txt:12'),
      join(f.root, 'literal.txt#L7'),
    ],
  )
  const item = scan.panes[0]!.items.find(
    (item) => item.kind === 'file' && item.path === join(f.root, 'column.ts'),
  )!
  assert(item.kind === 'file' && item.path)
  const opened = await f.open(item.path)
  assert.equal(opened.status, 200)
  const metadata = (await opened.json()) as WindowContentOpen
  assert.equal(metadata.filename, 'column.ts')
})

test('unavailable metadata returns available links with a partial-result flag', async (t) => {
  const f = await fixture(t, undefined, async () => {
    throw new Error('Connection unavailable')
  })
  const scan = await f.scan()
  assert.equal(scan.incomplete, true)
  assert.deepEqual(
    scan.panes[0]!.items.map((item) => item.kind),
    ['link'],
  )
})

test('connection replacement, logout and request cancellation abort an ongoing metadata scan', async (t) => {
  for (const cause of ['connection', 'logout', 'request'] as const)
    await t.test(cause, async (t) => {
      let started!: () => void
      const ready = new Promise<void>((resolve) => {
        started = resolve
      })
      const f = await fixture(t, undefined, async (_source, _paths, signal) => {
        started()
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        )
        signal.throwIfAborted()
        return new Map()
      })
      const controller = new AbortController()
      const pending = f.service.check(
        f.runtime.id,
        [join(f.root, 'report.txt')],
        'first-session',
        controller.signal,
      )
      await ready
      if (cause === 'connection')
        f.store.put('connection', { ...f.connection, transport: 'ssh', target: 'changed.invalid' })
      else if (cause === 'logout') f.store.removeSession('first-session')
      else controller.abort()
      await assert.rejects(pending)
    })
})

test('cancelling a selected-file transfer removes staged partials and never adds a card', async (t) => {
  let started!: () => void
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })
  const f = await fixture(t, async (_source, _path, signal) => ({
    filename: 'report.txt',
    size: 20,
    chunks: (async function* () {
      yield Buffer.from('partial')
      started()
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', () => resolve(), { once: true })
      })
      signal.throwIfAborted()
    })(),
    close: async () => {},
  }))
  const controller = new AbortController()
  const pending = f.service.open(
    f.runtime.id,
    'window',
    join(f.root, 'report.txt'),
    'first-session',
    controller.signal,
  )
  await ready
  controller.abort()
  await assert.rejects(pending)
  assert.deepEqual(await partials(f.root), [])
  assert.equal(f.store.get<Canvas>('canvas', f.canvas.id)!.nodes.length, 1)
})

test('cancellation before asset commit also removes the partial file', async (t) => {
  const f = await fixture(t),
    upload = await f.assets.begin({ filename: 'pending.txt', size: 3 })
  await upload.write(Buffer.from('abc'))
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    upload.complete(
      {
        staged: {
          kind: 'scan',
          runtimeId: f.runtime.id,
          windowId: 'window',
          connection: 'Fixture',
        },
      },
      controller.signal,
    ),
  )
  assert.deepEqual(await partials(f.root), [])
})

test('logout or connection replacement cancels an active pull and cleans partials', async (t) => {
  for (const cause of ['logout', 'connection'] as const)
    await t.test(cause, async (t) => {
      let started!: () => void
      const ready = new Promise<void>((resolve) => {
        started = resolve
      })
      const f = await fixture(t, async (_source, _path, signal) => ({
        filename: 'report.txt',
        size: 20,
        chunks: (async function* () {
          yield Buffer.from('partial')
          started()
          await new Promise<void>((resolve) => {
            if (signal.aborted) resolve()
            else signal.addEventListener('abort', () => resolve(), { once: true })
          })
          signal.throwIfAborted()
        })(),
        close: async () => {},
      }))
      const pending = f.service.open(
        f.runtime.id,
        'window',
        join(f.root, 'report.txt'),
        'first-session',
        new AbortController().signal,
      )
      await ready
      if (cause === 'logout') f.store.removeSession('first-session')
      else
        f.store.put('connection', { ...f.connection, transport: 'ssh', target: 'changed.invalid' })
      await assert.rejects(pending)
      assert.deepEqual(await partials(f.root), [])
    })
})

test('inline tool paths reconstruct arbitrary measured hard wraps and keep special filename characters', async (t) => {
  const f = await fixture(t),
    relative = 'dist/2026/11/05/canvas-note-ime-video/sheet-4.png'
  await mkdir(join(f.root, 'dist/2026/11/05/canvas-note-ime-video'), { recursive: true })
  await writeFile(join(f.root, relative), 'synthetic image')
  for (const [prefix, end] of [
    ['Reading ', 'canvas-note-ime'],
    ['└ ', 'canvas-note-ime-vide'],
  ] as const) {
    const first = prefix + join(f.root, 'dist/2026/11/05', end)
    f.setContent([
      {
        ...pane([first, relative.slice(relative.indexOf(end) + end.length)], f.root),
        columns: cellWidth(first),
      },
    ])
    assert.deepEqual(
      (await f.scan()).panes.flatMap((pane) =>
        pane.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
      ),
      [join(f.root, relative)],
    )
  }
  const relativeLong = 'docs/' + 'piece'.repeat(12) + '(最终)[1].png'
  await mkdir(join(f.root, 'docs'))
  await writeFile(join(f.root, relativeLong), 'synthetic')
  const start = '@docs/' + 'piece'.repeat(3),
    columns = start.length
  const rest = relativeLong.slice(start.length - 1).match(new RegExp(`.{1,${columns}}`, 'gu'))!
  f.setContent([{ ...pane([start, ...rest], f.root), columns }])
  assert.deepEqual(
    (await f.scan()).panes.flatMap((pane) =>
      pane.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
    ),
    [join(f.root, relativeLong)],
  )
})

test('hard-wrap whitespace has at most two interpretations and ambiguous existing files are not guessed', async (t) => {
  const f = await fixture(t)
  await mkdir(join(f.root, 'docs'))
  await writeFile(join(f.root, 'docs/real name.png'), 'spaced')
  f.setContent([pane(['Image (docs/real', ' name.png)'], f.root)])
  assert.deepEqual(
    (await f.scan()).panes.flatMap((pane) =>
      pane.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
    ),
    [join(f.root, 'docs/real name.png')],
  )
  await writeFile(join(f.root, 'docs/realname.png'), 'unspaced')
  assert.deepEqual(
    (await f.scan()).panes,
    [],
    'two existing interpretations do not select an arbitrary file',
  )
  const candidate = contentCandidates(
    [pane(['Image (docs/long', ' part', ' name.png)'], f.root)],
    cellWidth,
  )
  assert(
    [...candidate.fileChoices.values()].every(
      (choice) => choice.paths.length <= 2 && choice.references.length <= 2,
    ),
  )
  const authoritative = pane(['Image (docs/real', ' name.png)'], f.root)
  authoritative.links = [{ label: 'Exact image', url: `file://${f.root}/docs/real%20name.png` }]
  f.setContent([authoritative])
  assert.deepEqual(
    (await f.scan()).panes.flatMap((pane) =>
      pane.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
    ),
    [join(f.root, 'docs/real name.png')],
  )
})

test('application-indented code paths join unfinished fragments without reaching the pane edge', async (t) => {
  const f = await fixture(t),
    directory = join(f.root, 'pkuandroid-lite-client')
  await mkdir(directory)
  const path = join(directory, 'pkuandroid-v3.0.1-lite.apk')
  await writeFile(path, 'synthetic package')
  const split = path.indexOf('pkuandroid-lite-client') + 'pkuan'.length
  for (const [prefix, indent] of [
    ['    ', '    '],
    ['  adb install -r ', '                 '],
    ['  Reading ', '  '],
  ]) {
    const first = prefix + path.slice(0, split)
    for (const margin of [2, 12, 40]) {
      f.setContent([
        {
          ...pane([first, indent + path.slice(split)], f.root),
          columns: cellWidth(first) + margin,
        },
      ])
      assert.deepEqual(
        (await f.scan()).panes.flatMap((group) =>
          group.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
        ),
        [path],
      )
    }
  }
})

test('versioned filename fragments join a visible suffix in indented displays and stable table cells', async (t) => {
  const f = await fixture(t)
  for (const extension of ['apk', 'zip', 'pdf']) {
    const name = `pkuandroid-v3.0.1-lite.${extension}`,
      path = join(f.root, name)
    await writeFile(path, 'synthetic file')
    for (const lines of [
      ['    pkuandroid-v3.0.1', `    -lite.${extension}`],
      ['│ 文件 │ pkuandroid-v3.0.1       │', `│      │ ${`-lite.${extension}`.padEnd(24)}│`],
      ['| file | pkuandroid-v3.0.1       |', `|      | ${`-lite.${extension}`.padEnd(24)}|`],
      ['file │ pkuandroid-v3.0.1', `     │ -lite.${extension}`],
      ['file │ 交付物路径: pkuandroid-v3.0.1', `     │ -lite.${extension}`],
      ['file │ 交付物路径: pkuandroid-v3.0.1', `     │ -lite.${extension} (2.1 MB, ready)`],
    ]) {
      f.setContent([{ ...pane(lines, f.root), columns: 120 }])
      assert.deepEqual(
        (await f.scan()).panes.flatMap((group) =>
          group.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
        ),
        [path],
      )
    }
  }
  f.setContent([{ ...pane(['    missing-v3.0.1', '    -lite.apk'], f.root), columns: 120 }])
  assert.deepEqual(
    (await f.scan()).panes,
    [],
    'reconstruction never bypasses connection file validation',
  )
  const parenthesized = 'package-v1.2.3-lite(1).apk'
  await writeFile(join(f.root, parenthesized), 'synthetic file')
  f.setContent([
    { ...pane(['file │ package-v1.2.3', '     │ -lite(1).apk (2.1 MB)'], f.root), columns: 120 },
  ])
  assert.deepEqual(
    (await f.scan()).panes.flatMap((group) =>
      group.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
    ),
    [join(f.root, parenthesized)],
    'parentheses inside the filename remain literal',
  )
})

test('layout continuation does not merge independent files, records, panes or changed indentation', async (t) => {
  const f = await fixture(t)
  for (const name of [
    'report.md',
    'other.md',
    'report.mdother.md',
    'report.md-lite.apk',
    'version-v3.0.1-lite.apk',
    'shortname.apk',
  ])
    await writeFile(join(f.root, name), 'synthetic file')
  const paths = (groups: ContentPane[]) =>
    contentCandidates(groups, cellWidth).panes.flatMap((group) =>
      group.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
    )
  for (const first of ['report.md', 'report.md,', 'report.md:3']) {
    assert(
      !paths([pane([`  ${first}`, '  -lite.apk'], f.root)]).includes(
        join(f.root, 'report.md-lite.apk'),
      ),
    )
  }
  assert(
    !paths([pane(['  report.md', '  other.md'], f.root)]).includes(
      join(f.root, 'report.mdother.md'),
    ),
  )
  for (const lines of [
    ['  short', '  name.apk'],
    ['file │ short', '     │ name.apk'],
    ['│ file │ /tmp/short        │', '│      │ name.apk          │'],
  ])
    assert(
      !paths([pane(lines, f.root)]).some((path) => path?.endsWith('/shortname.apk')),
      JSON.stringify(lines),
    )
  for (const following of [
    '  - lite.apk',
    '  --lite.apk',
    '  ./lite.apk',
    '  ../lite.apk',
    '  /tmp/lite.apk',
    '   -lite.apk',
    '',
    '  words here',
  ])
    assert(
      !paths([pane(['  version-v3.0.1', following], f.root)]).includes(
        join(f.root, 'version-v3.0.1-lite.apk'),
      ),
      following,
    )
  assert(
    !paths([pane(['  version-v3.0.1'], f.root), pane(['  -lite.apk'], f.root, 'other')]).includes(
      join(f.root, 'version-v3.0.1-lite.apk'),
    ),
  )
  const top = '│ file │ version-v3.0.1     │',
    continuation = '│      │ -lite.apk          │'
  for (const lines of [
    [top, continuation.replace('│      │', '│ next │')],
    [top, continuation.replace('│      │', '│ 文文 │')],
    [top, ' ' + continuation],
    [top, '├──────┼────────────────────┤', continuation],
    [top, '', continuation],
    [top, continuation.replace('          │', '           │')],
  ])
    assert(
      !paths([{ ...pane(lines, f.root), columns: 120 }]).includes(
        join(f.root, 'version-v3.0.1-lite.apk'),
      ),
      JSON.stringify(lines),
    )
  f.setContent([{ ...pane(['  report.md', '  other.md'], f.root), columns: 120 }])
  assert.deepEqual(
    (await f.scan()).panes.flatMap((group) =>
      group.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
    ),
    [join(f.root, 'report.md'), join(f.root, 'other.md')],
  )
})

test('layout wraps preserve two whitespace interpretations and share the bounded scan budget', async (t) => {
  const f = await fixture(t)
  await writeFile(join(f.root, 'version-v3.0.1-lite.apk'), 'compact')
  await writeFile(join(f.root, 'version-v3.0.1  -lite.apk'), 'spaced')
  f.setContent([{ ...pane(['  version-v3.0.1', '  -lite.apk'], f.root), columns: 120 }])
  assert.deepEqual(
    (await f.scan()).panes,
    [],
    'multiple existing whitespace interpretations remain ambiguous',
  )
  f.setContent([{ ...pane(['  version-v3.0.1', '  -lite.apk (2.1 MB)'], f.root), columns: 120 }])
  assert.deepEqual(
    (await f.scan()).panes,
    [],
    'a trailing annotation does not discard the literal boundary whitespace interpretation',
  )
  await rm(join(f.root, 'version-v3.0.1-lite.apk'))
  assert.deepEqual(
    (await f.scan()).panes.flatMap((group) =>
      group.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
    ),
    [join(f.root, 'version-v3.0.1  -lite.apk')],
  )
  const rows = Array.from({ length: 250 }, (_, index) => [
    `│ file │ version${index.toString().padStart(3, '0')}.1 │`,
    '│      │ -lite.apk    │',
  ]).flat()
  const candidates = contentCandidates([{ ...pane(rows, f.root), columns: 120 }], cellWidth)
  assert(candidates.truncated)
  assert(candidates.panes.flatMap((group) => group.items).length <= 200)
  assert(
    [...candidates.fileChoices.values()].every(
      (choice) => choice.paths.length <= 2 && choice.references.length <= 2,
    ),
  )
  const oversized = contentCandidates(
    [pane([`│ file │ /tmp/${'x'.repeat(9000)} │`, '│      │ -lite.apk │'], f.root)],
    cellWidth,
  )
  assert(
    !oversized.panes
      .flatMap((group) => group.items)
      .some((item) => item.kind === 'file' && (item.path?.length || 0) > 8192),
  )
})

test('plain file URLs resolve to local paths and join application hard wraps under a hanging indent', async (t) => {
  const f = await fixture(t),
    directory = join(f.root, 'tour6', 'agents', 'legacy-dialogs')
  await mkdir(directory, { recursive: true })
  const names = [
    'desktop-settings.png',
    'mobile-terminal-defaults.png',
    'mobile-connection-advanced.png',
  ]
  for (const name of names) await writeFile(join(directory, name), 'synthetic image')
  const [short, tail, slash] = names.map((name) => `    file://${join(directory, name)}`)
  const columns = cellWidth(tail!) - 1,
    middle = slash!.indexOf('legacy-dialogs') + 'legacy-di'.length
  f.setContent([
    {
      ...pane(
        [
          '  这些都是新版本截图里我已经看过的几张，点链接直接打开。',
          '',
          '  - 桌面版设置：统一行布局，开关已修好',
          short!,
          '  - 手机上嵌套的终端默认设置：…',
          tail!.slice(0, columns),
          '    ' + tail!.slice(columns),
          '  - 手机上的添加连接：SSH，高级设置已展开',
          slash!.slice(0, middle),
          '    ' + slash!.slice(middle),
        ],
        '/elsewhere',
      ),
      columns,
    },
  ])
  assert.deepEqual(
    (await f.scan()).panes.flatMap((group) =>
      group.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
    ),
    names.map((name) => join(directory, name)),
  )
})

test('file URL text ignores hosts and fragments, decodes names and sheds surrounding punctuation', async (t) => {
  const f = await fixture(t)
  await writeFile(join(f.root, '带 空格.txt'), 'synthetic text')
  await writeFile(join(f.root, 'code.ts'), 'synthetic code')
  await writeFile(join(f.root, 'plain.txt'), 'synthetic text')
  const encoded = `file://${f.root}/${encodeURIComponent('带 空格.txt')}`
  f.setContent([
    pane(
      [
        `看这里（${encoded}）， 以及 file://localhost${f.root}/code.ts#L10。`,
        `[report](FILE://${f.root}/report.txt), file://${f.root}/code.ts:12:3 和 ${f.root}/plain.txt。`,
        `file://${f.root}/missing.txt file://${f.root}/%E0%A4%A file:relative.txt file://`,
        '链接 https://example.test/docs。',
      ],
      '/elsewhere',
    ),
  ])
  assert.deepEqual(
    (await f.scan()).panes[0]!.items.map((item) => (item.kind === 'file' ? item.path : item.url)),
    [
      join(f.root, '带 空格.txt'),
      join(f.root, 'code.ts'),
      join(f.root, 'report.txt'),
      join(f.root, 'plain.txt'),
      'https://example.test/docs',
    ],
  )
})
