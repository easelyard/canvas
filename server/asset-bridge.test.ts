import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AssetStore } from './assets.ts'
import { serveAssetRequest } from './asset-bridge.ts'
import { OpenDownloadService } from './open-download.ts'
import { Store, type Connection, type Runtime, type RuntimeConnection } from './state.ts'
import { cliArgs, testCli } from '../cli/test-cli.ts'
import { testRuntimeId, testConnectionId } from './test-ids.ts'

const connection: Connection = { id: testConnectionId(), name: 'Fixture', transport: 'local' }

/** A Canvas server with one connection and no browser at all, and its CLI in one terminal. */
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-asset-bridge-'))
  const registry = join(root, 'registry'),
    sockets = join(root, 'sockets'),
    home = join(root, 'home'),
    work = join(root, 'work')
  for (const directory of [registry, sockets]) await mkdir(directory, { mode: 0o700 })
  await mkdir(home)
  await mkdir(work)
  // Where herdr puts its socket by default, so a process outside any pane finds it too.
  const config = join(root, 'config')
  await mkdir(join(config, 'herdr'), { recursive: true })
  const nativeSocket = join(config, 'herdr', 'herdr.sock')
  const store = new Store(join(root, 'canvas.db'))
  store.put('connection', connection)
  const runtimeRecord: Runtime = {
    id: testRuntimeId(),
    connectionId: connection.id,
    name: 'herdr',
    runtime: 'herdr',
    herdrSocket: nativeSocket,
  }
  store.put('runtime', runtimeRecord)
  const runtime: RuntimeConnection = store.requireRuntime(runtimeRecord.id).runtime
  const files = new AssetStore(root, store)
  const resources = {
    id: runtime.id,
    runtime: runtime.runtime,
    name: runtime.name,
    status: 'online',
    spaces: [
      {
        id: 'space',
        name: 'Space',
        windows: [
          {
            id: 'window',
            name: 'Window',
            status: 'idle',
            panes: [{ id: 'pane', name: '', active: true, status: 'idle' }],
          },
        ],
      },
    ],
  }
  const service = new OpenDownloadService({
    registryDirectory: registry,
    socketDirectory: sockets,
    deployCli: testCli,
    createUpload: (metadata) => files.begin(metadata),
    readTemporary: (id) => files.readTemporary(id),
    prepare: async (_runtime, localSocket) => ({
      nativeSocket,
      remoteSocket: localSocket,
      cleanup: async () => {},
    }),
    resources: async () => resources as never,
    recipient: async () => undefined,
    assets: (owner, runtimeId, window, header, socket) =>
      serveAssetRequest({ store, files, connection: owner, runtimeId, window }, header, socket),
  })
  await service.ensureRuntime(connection, runtime)
  t.after(async () => {
    await service.closeAll()
    await files.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  /** Runs `canvas assets …` in a pane, or with `pane: null` outside any (a daemon, a tmux-like session). */
  const canvas = (args: string[], pane: string | null = 'pane') =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, cliArgs(['assets', ...args]), {
        cwd: work,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          LANG: 'C.UTF-8',
          XDG_CONFIG_HOME: config,
          ...(pane === null ? {} : { HERDR_SOCKET_PATH: nativeSocket, HERDR_PANE_ID: pane }),
          CANVAS_BRIDGE_REGISTRY_DIR: registry,
        },
      })
      let stdout = '',
        stderr = ''
      child.stdout.on('data', (data) => (stdout += data))
      child.stderr.on('data', (data) => (stderr += data))
      child.once('error', reject)
      child.once('close', (code) => resolve({ code, stdout, stderr }))
    })
  return { root, home, work, store, runtime, canvas }
}

test('assets push, list, show, pull and rm work from a terminal with no browser open', async (t) => {
  const f = await fixture(t)
  await mkdir(join(f.work, 'site/img'), { recursive: true })
  await writeFile(join(f.work, 'site/index.html'), '<h1>v1</h1>')
  await writeFile(join(f.work, 'site/img/logo.svg'), '<svg/>')
  await writeFile(join(f.work, 'notes.md'), '# Notes')
  const pushed = await f.canvas(['push', 'site', 'notes.md', '-n', 'Landing page', '-d', 'A push'])
  assert.equal(pushed.code, 0, pushed.stderr)
  const id = pushed.stdout.trim()
  const asset = f.store.assets.get(id)!
  assert.deepEqual(
    asset.files.map((file) => file.path),
    ['site/img/logo.svg', 'site/index.html', 'notes.md'],
  )
  assert.deepEqual([asset.runtimeId, asset.windowId], [f.runtime.id, 'window'])
  // A push is a CLI upload of the pane's window, named as it was; each file keeps its path.
  assert.deepEqual(asset.provenance, { kind: 'cli', connection: 'Fixture', window: 'Window' })
  assert.deepEqual(asset.files.find((file) => file.path === 'notes.md')!.current.provenance, {
    kind: 'cli',
    connection: 'Fixture',
    window: 'Window',
    path: join(f.work, 'notes.md'),
  })
  assert.equal(asset.name, 'Landing page')
  assert.equal(asset.description, 'A push')
  assert.equal(
    f.store.assets.file(id, 'notes.md')?.origin?.path,
    join(f.work, 'notes.md'),
    'each pushed file keeps where it came from',
  )

  await writeFile(join(f.work, 'site/index.html'), '<h1>v2</h1>')
  const refused = await f.canvas(['push', '--to', id, 'site'])
  assert.equal(refused.code, 1)
  assert.match(
    refused.stderr,
    /already in this Asset: "site\/img\/logo\.svg", "site\/index\.html"; use --replace/u,
  )
  const replaced = await f.canvas(['push', '--to', id, '--replace', 'site'])
  assert.equal(replaced.code, 0, replaced.stderr)
  assert.match(replaced.stderr, /unchanged: site\/img\/logo\.svg/u)
  const index = f.store.assets.get(id)!.files.find((file) => file.path === 'site/index.html')!
  assert.deepEqual(
    index.versions.map((version) => version.version),
    [2, 1],
  )
  // With no files, a push renames the Asset or says more under its name.
  assert.equal((await f.canvas(['push', '--to', id, '-n', 'Renamed', '-d', 'Nightly'])).code, 0)
  assert.deepEqual(
    [f.store.assets.get(id)!.name, f.store.assets.get(id)!.description],
    ['Renamed', 'Nightly'],
  )

  const listed = await f.canvas(['list'])
  assert.equal(listed.code, 0, listed.stderr)
  assert.match(listed.stdout, new RegExp(`^${id}  .*   3 files .* Renamed\\n$`, 'u'))
  assert.equal(
    (await f.canvas(['list'], 'other-pane')).stdout,
    '',
    "another pane's terminal lists its own",
  )
  assert.match((await f.canvas(['list', '--all'], 'other-pane')).stdout, new RegExp(id, 'u'))
  const shown = await f.canvas(['show', id])
  assert.match(shown.stdout, /site\/index\.html {2}v2 .*\n {2}v1 /u)

  const pulled = await f.canvas(['pull', id])
  assert.equal(pulled.code, 0, pulled.stderr)
  const paths = pulled.stdout.trim().split('\n')
  const inbox = join(f.home, '.local/share/canvas/inbox')
  assert(
    paths.every((path) => path.startsWith(inbox + '/')),
    'pull defaults to the inbox',
  )
  assert.equal(
    await readFile(
      paths.find((path) => path.endsWith('site/index.html'))!,
      'utf8',
    ),
    '<h1>v2</h1>',
  )
  const older = await f.canvas(['pull', id, 'site/index.html', '--version', '1', '-o', 'out'])
  assert.equal(older.code, 0, older.stderr)
  assert.equal(await readFile(join(f.work, 'out/site/index.html'), 'utf8'), '<h1>v1</h1>')
  const again = await f.canvas(['pull', id, '-o', 'out'])
  assert.equal(again.code, 1)
  assert.match(again.stderr, /already exists: .*out\/site\/index\.html/u)
  assert.deepEqual(
    await readdir(join(f.work, 'out/site')),
    ['index.html'],
    'a refused pull writes nothing',
  )
  assert.match((await f.canvas(['pull', id, 'missing'])).stderr, /not in this Asset/u)
  // A name that starts with dots is a name, not a way out of the destination.
  await writeFile(join(f.work, '..env'), 'DOTS=1')
  assert.equal((await f.canvas(['push', '--to', id, '..env'])).code, 0)
  const dotted = await f.canvas(['pull', id, '..env', '-o', 'dots'])
  assert.equal(dotted.code, 0, dotted.stderr)
  assert.equal(await readFile(join(f.work, 'dots/..env'), 'utf8'), 'DOTS=1')
  assert.equal(f.store.assets.get(id)!.pushedAt! >= asset.pushedAt!, true, 'a push dates the Asset')

  assert.equal(
    (await f.canvas(['rm', '--from', id, 'site/'])).code,
    0,
    'a folder may end in a slash',
  )
  assert.equal((await f.canvas(['rm', '--from', id, '..env'])).code, 0)
  assert.deepEqual(
    f.store.assets.get(id)!.files.map((file) => file.path),
    ['notes.md'],
  )
  assert.equal((await f.canvas(['rm', '--from', id])).code, 0)
  assert.equal(f.store.assets.get(id), undefined)
  assert.match((await f.canvas(['show', id])).stderr, /no such Asset/u)
})

test('a push from a pane Canvas cannot name belongs to its connection alone', async (t) => {
  const f = await fixture(t)
  await writeFile(join(f.work, 'log.txt'), 'output')
  const pushed = await f.canvas(['push', 'log.txt'], 'unknown-pane')
  assert.equal(pushed.code, 0, pushed.stderr)
  const asset = f.store.assets.get(pushed.stdout.trim())!
  assert.deepEqual([asset.runtimeId, asset.windowId], [f.runtime.id, undefined])
})

test('outside any pane, as in a daemon, every assets command works for the connection alone', async (t) => {
  const f = await fixture(t)
  await writeFile(join(f.work, 'daemon.log'), 'from a daemon')
  const pushed = await f.canvas(['push', 'daemon.log', '-d', 'Daemon output'], null)
  assert.equal(pushed.code, 0, pushed.stderr)
  const id = pushed.stdout.trim()
  const asset = f.store.assets.get(id)!
  assert.deepEqual(
    [asset.runtimeId, asset.windowId],
    [f.runtime.id, undefined],
    'no terminal, only the connection',
  )
  // `list` outside a pane shows the connection's own Assets, those without a terminal.
  const listed = await f.canvas(['list'], null)
  assert.equal(listed.code, 0, listed.stderr)
  assert.match(listed.stdout, new RegExp(id))
  assert.equal((await f.canvas(['list', '--all'], null)).code, 0)
  assert.equal((await f.canvas(['show', id], null)).code, 0)
  const pulled = await f.canvas(['pull', id, '-o', 'copy'], null)
  assert.equal(pulled.code, 0, pulled.stderr)
  assert.equal(await readFile(join(f.work, 'copy', 'daemon.log'), 'utf8'), 'from a daemon')
  assert.equal((await f.canvas(['rm', '--from', id], null)).code, 0)
  assert.equal(f.store.assets.get(id), undefined)
})

test('assets commands refuse bad usage before contacting Canvas', async (t) => {
  const f = await fixture(t)
  for (const args of [
    ['push'],
    ['pull'],
    ['pull', 'not-an-id'],
    ['rm', 'x'],
    ['list', 'extra'],
    ['pull', randomUUID(), 'a', 'b', '--version', '1'],
    ['list', '--to', randomUUID()],
    ['unknown'],
  ]) {
    const result = await f.canvas(args)
    assert.equal(result.code, 2, `${args.join(' ')}: ${result.stderr}`)
    assert.match(result.stderr, /Usage: canvas assets/u)
  }
})
