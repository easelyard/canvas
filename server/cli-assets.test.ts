import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { connectFixture } from './test-connect.ts'

test('assets push, list, show, pull and rm work from a terminal with no browser open', async (t) => {
  const f = await connectFixture(t)
  await mkdir(join(f.work, 'site/img'), { recursive: true })
  await writeFile(join(f.work, 'site/index.html'), '<h1>v1</h1>')
  await writeFile(join(f.work, 'site/img/logo.svg'), '<svg/>')
  await writeFile(join(f.work, 'notes.md'), '# Notes')
  const pushed = await f.canvas([
    'assets',
    'push',
    'site',
    'notes.md',
    '-n',
    'Landing page',
    '-d',
    'A push',
  ])
  assert.equal(pushed.code, 0, pushed.stderr)
  const id = pushed.stdout.trim()
  const asset = f.store.assets.get(id)!
  assert.deepEqual(
    asset.files.map((file) => file.path),
    ['site/img/logo.svg', 'site/index.html', 'notes.md'],
  )
  // The pane's window is named as it was when read; each file keeps its path.
  assert.deepEqual([asset.runtimeId, asset.windowId], [f.runtime.id, 'origin'])
  assert.deepEqual(asset.provenance, { kind: 'cli', connection: 'Alpha', window: 'agent' })
  assert.deepEqual(asset.files.find((file) => file.path === 'notes.md')!.current.provenance, {
    kind: 'cli',
    connection: 'Alpha',
    window: 'agent',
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
  const refused = await f.canvas(['assets', 'push', '--to', id, 'site'])
  assert.equal(refused.code, 1)
  assert.match(
    refused.stderr,
    /already in this Asset: "site\/img\/logo\.svg", "site\/index\.html"; use --replace/u,
  )
  const replaced = await f.canvas(['assets', 'push', '--to', id, '--replace', 'site'])
  assert.equal(replaced.code, 0, replaced.stderr)
  assert.match(replaced.stderr, /unchanged: site\/img\/logo\.svg/u)
  const index = f.store.assets.get(id)!.files.find((file) => file.path === 'site/index.html')!
  assert.deepEqual(
    index.versions.map((version) => version.version),
    [2, 1],
  )
  // With no files, a push renames the Asset or says more under its name.
  assert.equal(
    (await f.canvas(['assets', 'push', '--to', id, '-n', 'Renamed', '-d', 'Nightly'])).code,
    0,
  )
  assert.deepEqual(
    [f.store.assets.get(id)!.name, f.store.assets.get(id)!.description],
    ['Renamed', 'Nightly'],
  )

  const listed = await f.canvas(['assets', 'list'])
  assert.equal(listed.code, 0, listed.stderr)
  assert.match(listed.stdout, new RegExp(`^${id}  .*   3 files .* Renamed\\n$`, 'u'))
  assert.equal(
    (await f.canvas(['assets', 'list'], 'build-pane')).stdout,
    '',
    "another window's terminal lists its own",
  )
  assert.match(
    (await f.canvas(['assets', 'list', '--all'], 'build-pane')).stdout,
    new RegExp(id, 'u'),
  )
  const shown = await f.canvas(['assets', 'show', id])
  assert.match(shown.stdout, /site\/index\.html {2}v2 .*\n {2}v1 /u)

  const pulled = await f.canvas(['assets', 'pull', id])
  assert.equal(pulled.code, 0, pulled.stderr)
  const paths = pulled.stdout.trim().split('\n')
  const inbox = join(f.root, 'home', '.local/share/canvas/inbox')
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
  const older = await f.canvas([
    'assets',
    'pull',
    id,
    'site/index.html',
    '--version',
    '1',
    '-o',
    'out',
  ])
  assert.equal(older.code, 0, older.stderr)
  assert.equal(await readFile(join(f.work, 'out/site/index.html'), 'utf8'), '<h1>v1</h1>')
  const again = await f.canvas(['assets', 'pull', id, '-o', 'out'])
  assert.equal(again.code, 1)
  assert.match(again.stderr, /already exists: .*out\/site\/index\.html/u)
  assert.deepEqual(
    await readdir(join(f.work, 'out/site')),
    ['index.html'],
    'a refused pull writes nothing',
  )
  assert.match((await f.canvas(['assets', 'pull', id, 'missing'])).stderr, /not in this Asset/u)
  // A name that starts with dots is a name, not a way out of the destination.
  await writeFile(join(f.work, '..env'), 'DOTS=1')
  assert.equal((await f.canvas(['assets', 'push', '--to', id, '..env'])).code, 0)
  const dotted = await f.canvas(['assets', 'pull', id, '..env', '-o', 'dots'])
  assert.equal(dotted.code, 0, dotted.stderr)
  assert.equal(await readFile(join(f.work, 'dots/..env'), 'utf8'), 'DOTS=1')
  assert.equal(f.store.assets.get(id)!.pushedAt! >= asset.pushedAt!, true, 'a push dates the Asset')

  assert.equal(
    (await f.canvas(['assets', 'rm', '--from', id, 'site/'])).code,
    0,
    'a folder may end in a slash',
  )
  assert.equal((await f.canvas(['assets', 'rm', '--from', id, '..env'])).code, 0)
  assert.deepEqual(
    f.store.assets.get(id)!.files.map((file) => file.path),
    ['notes.md'],
  )
  assert.equal((await f.canvas(['assets', 'rm', '--from', id])).code, 0)
  assert.equal(f.store.assets.get(id), undefined)
  assert.match((await f.canvas(['assets', 'show', id])).stderr, /no such Asset/u)
})

test("a push from another window's pane belongs to that window, never a guessed one", async (t) => {
  const f = await connectFixture(t)
  await writeFile(join(f.work, 'log.txt'), 'output')
  const pushed = await f.canvas(['assets', 'push', 'log.txt'], 'build-pane')
  assert.equal(pushed.code, 0, pushed.stderr)
  const asset = f.store.assets.get(pushed.stdout.trim())!
  assert.deepEqual([asset.runtimeId, asset.windowId], [f.runtime.id, 'build'])
  const refused = await f.canvas(['assets', 'push', 'log.txt'], 'unknown-pane')
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /herdr pane is unavailable/u)
})

test('outside any pane, as in a daemon, every assets command works for the connection alone', async (t) => {
  const f = await connectFixture(t)
  await writeFile(join(f.work, 'daemon.log'), 'from a daemon')
  const pushed = await f.canvas(['assets', 'push', 'daemon.log', '-d', 'Daemon output'], null)
  assert.equal(pushed.code, 0, pushed.stderr)
  const id = pushed.stdout.trim()
  const asset = f.store.assets.get(id)!
  assert.deepEqual(
    [asset.runtimeId, asset.windowId],
    [f.runtime.id, undefined],
    'no terminal, only the connection',
  )
  // `list` outside a pane shows the connection's own Assets, those without a terminal.
  const listed = await f.canvas(['assets', 'list'], null)
  assert.equal(listed.code, 0, listed.stderr)
  assert.match(listed.stdout, new RegExp(id))
  assert.equal((await f.canvas(['assets', 'list', '--all'], null)).code, 0)
  assert.equal((await f.canvas(['assets', 'show', id], null)).code, 0)
  const pulled = await f.canvas(['assets', 'pull', id, '-o', 'copy'], null)
  assert.equal(pulled.code, 0, pulled.stderr)
  assert.equal(await readFile(join(f.work, 'copy', 'daemon.log'), 'utf8'), 'from a daemon')
  assert.equal((await f.canvas(['assets', 'rm', '--from', id], null)).code, 0)
  assert.equal(f.store.assets.get(id), undefined)
})

test('assets commands refuse bad usage before contacting Canvas', async (t) => {
  const f = await connectFixture(t)
  for (const args of [
    ['assets', 'push'],
    ['assets', 'pull'],
    ['assets', 'pull', 'not-an-id'],
    ['assets', 'rm', 'x'],
    ['assets', 'list', 'extra'],
    ['assets', 'pull', randomUUID(), 'a', 'b', '--version', '1'],
    ['assets', 'list', '--to', randomUUID()],
    ['assets', 'unknown'],
  ]) {
    const result = await f.canvas(args)
    assert.equal(result.code, 2, `${args.join(' ')}: ${result.stderr}`)
    assert.match(result.stderr, /Usage: canvas assets/u)
  }
})
