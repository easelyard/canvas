import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { duplexPair } from 'node:stream'
import { idDigits, newId } from '../shared/ids.ts'
import { serveAssetRequest } from '../server/cli-assets.ts'
import { connectFixture } from '../server/test-connect.ts'

test('assets push, ls, show, pull and rm work from a terminal with no browser open', async (t) => {
  const f = await connectFixture(t)
  const assets = (...args: string[]) => f.canvas(['assets', ...args])
  await mkdir(join(f.work, 'site/img'), { recursive: true })
  await writeFile(join(f.work, 'site/index.html'), '<h1>v1</h1>')
  await writeFile(join(f.work, 'site/img/logo.svg'), '<svg/>')
  await writeFile(join(f.work, 'notes.md'), '# Notes')
  const pushed = await assets('push', 'site', 'notes.md', '-n', 'Landing page', '-d', 'A push')
  assert.equal(pushed.code, 0, pushed.stderr)
  const id = pushed.stdout.trim()
  const asset = f.store.assets.get(id)!
  assert.deepEqual(
    asset.files.map((file) => file.path),
    ['site/img/logo.svg', 'site/index.html', 'notes.md'],
  )
  assert.deepEqual([asset.runtimeId, asset.terminalId], [f.runtime.id, f.terminalId('origin')])
  // A push is a CLI upload of the pane's window, named as it was; each file keeps its path.
  assert.deepEqual(asset.provenance, { kind: 'cli', connection: 'Alpha', window: 'agent' })
  assert.deepEqual(asset.files.find((file) => file.path === 'notes.md')!.current.provenance, {
    kind: 'cli',
    connection: 'Alpha',
    window: 'agent',
    path: join(f.work, 'notes.md'),
  })
  assert.equal(asset.name, 'Landing page')
  assert.equal(asset.description, 'A push')
  await writeFile(join(f.work, 'site/index.html'), '<h1>v2</h1>')
  const refused = await assets('push', '--to', id, 'site')
  assert.equal(refused.code, 1)
  assert.match(
    refused.stderr,
    /already in this Asset: "site\/img\/logo\.svg", "site\/index\.html"; use --replace/u,
  )
  const replaced = await assets('push', '--to', id, '--replace', 'site')
  assert.equal(replaced.code, 0, replaced.stderr)
  assert.match(replaced.stderr, /unchanged: site\/img\/logo\.svg/u)
  const index = f.store.assets.get(id)!.files.find((file) => file.path === 'site/index.html')!
  assert.deepEqual(
    index.versions.map((version) => version.version),
    [2, 1],
  )
  // With no files, a push renames the Asset or says more under its name.
  assert.equal((await assets('push', '--to', id, '-n', 'Renamed', '-d', 'Nightly')).code, 0)
  assert.deepEqual(
    [f.store.assets.get(id)!.name, f.store.assets.get(id)!.description],
    ['Renamed', 'Nightly'],
  )

  const listed = await assets('ls')
  assert.equal(listed.code, 0, listed.stderr)
  assert.match(listed.stdout, new RegExp(`^${id}  .*   3 files .* Renamed\\n$`, 'u'))
  assert.equal(
    (await f.canvas(['assets', 'ls'], 'build-pane')).stdout,
    '',
    "another window's terminal lists its own",
  )
  assert.match(
    (await f.canvas(['assets', 'ls', '--all'], 'build-pane')).stdout,
    new RegExp(id, 'u'),
  )
  const shown = await assets('show', id)
  assert.match(shown.stdout, /site\/index\.html {2}v2 .*\n {2}v1 /u)

  const pulled = await assets('pull', id)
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
  const older = await assets('pull', id, 'site/index.html', '--version', '1', '-o', 'out')
  assert.equal(older.code, 0, older.stderr)
  assert.equal(await readFile(join(f.work, 'out/site/index.html'), 'utf8'), '<h1>v1</h1>')
  const again = await assets('pull', id, '-o', 'out')
  assert.equal(again.code, 1)
  assert.match(again.stderr, /already exists: .*out\/site\/index\.html/u)
  assert.deepEqual(
    await readdir(join(f.work, 'out/site')),
    ['index.html'],
    'a refused pull writes nothing',
  )
  assert.match((await assets('pull', id, 'missing')).stderr, /not in this Asset/u)
  // A name that starts with dots is a name, not a way out of the destination.
  await writeFile(join(f.work, '..env'), 'DOTS=1')
  assert.equal((await assets('push', '--to', id, '..env')).code, 0)
  const dotted = await assets('pull', id, '..env', '-o', 'dots')
  assert.equal(dotted.code, 0, dotted.stderr)
  assert.equal(await readFile(join(f.work, 'dots/..env'), 'utf8'), 'DOTS=1')

  assert.equal((await assets('rm', '--from', id, 'site/')).code, 0, 'a folder may end in a slash')
  assert.equal((await assets('rm', '--from', id, '..env')).code, 0)
  assert.deepEqual(
    f.store.assets.get(id)!.files.map((file) => file.path),
    ['notes.md'],
  )
  assert.equal((await assets('rm', '--from', id)).code, 0)
  assert.equal(f.store.assets.get(id), undefined)
  assert.match((await assets('show', id)).stderr, /no such Asset/u)
})

test('a named pane belongs to its window, and an unknown pane is refused', async (t) => {
  const f = await connectFixture(t)
  await writeFile(join(f.work, 'log.txt'), 'output')
  const pushed = await f.canvas(['assets', 'push', 'log.txt'], 'build-pane')
  assert.equal(pushed.code, 0, pushed.stderr)
  const asset = f.store.assets.get(pushed.stdout.trim())!
  assert.deepEqual([asset.runtimeId, asset.terminalId], [f.runtime.id, f.terminalId('build')])
  const refused = await f.canvas(['assets', 'push', 'log.txt'], 'unknown-pane')
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /Canvas has no terminal for pane `unknown-pane`/u)
})

test('outside any pane, as in a daemon, every assets command works for the connection alone', async (t) => {
  const f = await connectFixture(t)
  await writeFile(join(f.work, 'daemon.log'), 'from a daemon')
  const pushed = await f.canvas(['assets', 'push', 'daemon.log', '-d', 'Daemon output'], null)
  assert.equal(pushed.code, 0, pushed.stderr)
  const id = pushed.stdout.trim()
  const asset = f.store.assets.get(id)!
  assert.deepEqual(
    [asset.runtimeId, asset.terminalId],
    [f.runtime.id, undefined],
    'no terminal, only the connection',
  )
  // `ls` outside a pane shows the connection's own Assets, those without a terminal.
  const listed = await f.canvas(['assets', 'ls'], null)
  assert.equal(listed.code, 0, listed.stderr)
  assert.match(listed.stdout, new RegExp(id))
  assert.equal((await f.canvas(['assets', 'ls', '--all'], null)).code, 0)
  assert.equal((await f.canvas(['assets', 'show', id], null)).code, 0)
  const pulled = await f.canvas(['assets', 'pull', id, '-o', 'copy'], null)
  assert.equal(pulled.code, 0, pulled.stderr)
  assert.equal(await readFile(join(f.work, 'copy', 'daemon.log'), 'utf8'), 'from a daemon')
  assert.equal((await f.canvas(['assets', 'rm', '--from', id], null)).code, 0)
  assert.equal(f.store.assets.get(id), undefined)
})

test('assets commands escape what could act on a terminal, and nothing else', async (t) => {
  const f = await connectFixture(t)
  const name = '报告\u202e.txt'
  await writeFile(join(f.work, name), 'text')
  const pushed = await f.canvas(['assets', 'push', name, '-d', '第一行\n\u009b31m'])
  assert.equal(pushed.code, 0, pushed.stderr)
  const id = pushed.stdout.trim()
  const outputs = [
    (await f.canvas(['assets', 'ls'])).stdout,
    (await f.canvas(['assets', 'show', id])).stdout,
    (await f.canvas(['assets', 'push', '--to', id, name])).stderr,
    (await f.canvas(['assets', 'push', '--to', id, '--replace', name])).stderr,
  ]
  for (const output of outputs) {
    assert.match(output, /报告\\u202e/u)
    assert.doesNotMatch(output, /[\u0080-\u009f\p{Cf}]/u)
  }
  assert.match(outputs[1]!, /第一行\n\\u009b31m\n/u)
})

test('assets commands refuse bad usage before contacting Canvas', async (t) => {
  const f = await connectFixture(t)
  for (const args of [
    ['push'],
    ['pull', 'not-an-id'],
    ['pull', newId('asset', randomBytes(idDigits)), 'a', 'b', '--version', '1'],
  ]) {
    const result = await f.canvas(['assets', ...args])
    assert.equal(result.code, 2, `${args.join(' ')}: ${result.stderr}`)
  }
})

test('a machine that hangs up during a pull leaves nothing waiting for it', async (t) => {
  const f = await connectFixture(t)
  const asset = await f.addAsset('kept')
  const [client, host] = duplexPair()
  client.once('data', () => host.destroy())
  const context = { store: f.store, files: f.files, connection: f.connection }
  await serveAssetRequest(context, { action: 'pull', id: asset.id }, host)
  assert.equal(host.destroyed, true)
})

test('an Asset pull that keeps moving is not cut off by the idle limit', async (t) => {
  const f = await connectFixture(t)
  const bytes = randomBytes(512_000)
  const { hash } = await f.files.receive(
    (async function* () {
      yield bytes
    })(),
    bytes.length,
  )
  const asset = f.store.assets.create({
    provenance: { kind: 'upload' },
    description: '',
    files: [{ path: 'big', hash }],
  })
  const [host, client] = duplexPair()
  host.on('error', () => {})
  client.on('error', () => {})
  const done = serveAssetRequest(
    { store: f.store, files: f.files, connection: f.connection, idleMs: 800 },
    { action: 'pull', id: asset.id },
    host,
  )
  // The reader takes longer in total than the idle limit, but never stops for long.
  const chunks: Buffer[] = []
  client.pause()
  await new Promise<void>((resolve) => {
    const read = () => {
      for (
        let chunk = client.read() as Buffer | null;
        chunk;
        chunk = client.read() as Buffer | null
      )
        chunks.push(chunk)
      if (client.readableEnded) resolve()
      else setTimeout(read, 100)
    }
    read()
  })
  await done
  const [line, ...file] = Buffer.concat(chunks).toString('latin1').split('\n')
  assert.equal(JSON.parse(line!).ok, true)
  assert(Buffer.from(file.join('\n'), 'latin1').equals(bytes), 'the whole file arrived')
})

test(
  'a push refused mid-file says why instead of reporting a closed connection',
  { timeout: 15_000 },
  async (t) => {
    const f = await connectFixture(t)
    await writeFile(join(f.work, 'big'), randomBytes(24_000_000))
    f.files.receive = (async (bytes: AsyncIterable<Uint8Array>) => {
      for await (const chunk of bytes) throw new Error(`ENOSPC after ${chunk.length} bytes`)
      throw new Error('ENOSPC')
    }) as unknown as typeof f.files.receive
    const started = Date.now()
    const result = await f.canvas(['assets', 'push', 'big'], 'build-pane')
    assert.equal(result.code, 1)
    assert.match(result.stderr, /Canvas could not complete this request/u)
    assert.doesNotMatch(result.stderr, /Canvas connection closed/u)
    assert.ok(Date.now() - started < 5_000, 'the refusal stops the upload instead of draining it')
  },
)
