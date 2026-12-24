import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { duplexPair } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { setMachines, type Machines } from './machine.ts'
import { connectionIdOf } from './model.ts'
import { storedBlobs } from './test-blobs.ts'
import { connectFixture } from './test-connect.ts'
import { createTestConnection, createTestRuntime } from './test-runtime.ts'

/** The CLI runs on Alpha. Only the receiving machine's inbox is a stand-in. */
async function fixture(t: TestContext, firstChunk?: () => void, prefix = '/inbox/12345678_') {
  const f = await connectFixture(t)
  const beta = createTestConnection(f.store, { name: 'Beta', transport: 'connect' })
  const runtime = createTestRuntime(f.store, beta)
  const local = {
    terminalId: f.terminalId('build'),
    connection: f.connection.name,
    window: 'build',
  }
  const remote = {
    terminalId: f.store.directory.register(runtime.id, 'space', 'build', 'build'),
    connection: beta.name,
    window: 'build',
  }
  const start = (connectionId: string) =>
    f.store.automation.start('builder', connectionId, undefined, undefined, '')
  const payload = randomBytes(240_007)
  const filename = 'build 输出.bin'
  await writeFile(join(f.work, filename), payload)
  await writeFile(join(f.work, 'empty'), '')
  const received: { id: string; name: string; bytes: Buffer }[] = []
  const machine: Pick<Machines, 'stream'> = {
    async stream(connection, request) {
      assert.equal(request.kind, 'inbox')
      const [server, inbox] = duplexPair()
      const id = connectionIdOf(connection)
      const { name, size } = request
      const chunks: Buffer[] = []
      let seen = 0
      function finish() {
        received.push({ id, name, bytes: Buffer.concat(chunks) })
        inbox.end(JSON.stringify({ path: prefix + name }) + '\n')
      }
      if (!size) setImmediate(finish)
      inbox.on('data', (chunk: Buffer) => {
        if (!seen) firstChunk?.()
        if (server.destroyed) return
        chunks.push(chunk)
        seen += chunk.length
        if (seen >= size) finish()
      })
      return server
    },
  }
  setMachines(machine as Machines)
  t.after(() => setMachines(undefined))
  return { ...f, beta, local, remote, start, payload, filename, received }
}

test('a controller streams files to the held connection in argument order, with no Assets', async (t) => {
  const f = await fixture(t)
  const agent = f.start(f.connection.id)
  f.store.automation.take(agent, f.remote, true)
  const result = await f.canvas([
    'automation',
    'terminals',
    'upload',
    f.remote.terminalId,
    f.filename,
    'empty',
    '--session',
    agent.id,
  ])
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stdout, '/inbox/12345678_' + f.filename + '\n/inbox/12345678_empty\n')
  assert.deepEqual(f.received, [
    { id: f.beta.id, name: f.filename, bytes: f.payload },
    { id: f.beta.id, name: 'empty', bytes: Buffer.alloc(0) },
  ])
  assert.deepEqual(await storedBlobs(f.root), [])
})

test('a held terminal uploads to its controller without naming a session', async (t) => {
  const f = await fixture(t)
  const agent = f.start(f.beta.id)
  f.store.automation.take(agent, f.local, true)
  const result = await f.canvas(['automation', 'upload', f.filename], 'build-pane')
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stdout, '/inbox/12345678_' + f.filename + '\n')
  assert.deepEqual(f.received, [{ id: f.beta.id, name: f.filename, bytes: f.payload }])
  assert.deepEqual(await storedBlobs(f.root), [])
  const returned = f.store.automation.log
    .timeline(agent.id)
    .find((row) => row.kind === 'event' && row.event === 'operation')
  assert.ok(returned?.kind === 'event' && returned.event === 'operation')
  assert.equal(returned.label, f.filename)
  assert.equal(returned.operation, 'upload')
})

test('same-connection uploads in either direction tell the caller to read directly', async (t) => {
  const f = await fixture(t)
  const agent = f.start(f.connection.id)
  f.store.automation.take(agent, f.local, true)
  const results = [
    await f.canvas([
      'automation',
      'terminals',
      'upload',
      f.local.terminalId,
      f.filename,
      '--session',
      agent.id,
    ]),
    await f.canvas(['automation', 'upload', f.filename], 'build-pane'),
  ]
  for (const result of results) {
    assert.equal(result.code, 1, result.stderr)
    assert.match(result.stderr, /same connection/i)
    assert.match(result.stderr, /directly/i)
  }
  assert.deepEqual(f.received, [])
})

test('an upload needs a current takeover, even for a session with a take grant', async (t) => {
  const f = await fixture(t)
  const agent = f.start(f.connection.id)
  f.store.automation.grant(agent.id, f.remote, 'take')
  const held = await f.canvas([
    'automation',
    'terminals',
    'upload',
    f.remote.terminalId,
    f.filename,
    '--session',
    agent.id,
  ])
  assert.equal(held.code, 1, held.stderr)
  const free = await f.canvas(['automation', 'upload', f.filename], 'build-pane')
  assert.equal(free.code, 1, free.stderr)
  assert.deepEqual(f.received, [])
})

test('taking a terminal back mid-transfer stops the upload before the next file', async (t) => {
  const f = await fixture(t, () => f.automation.setExclusive(f.local, true))
  const agent = f.start(f.beta.id)
  f.store.automation.take(agent, f.local, true)
  const result = await f.canvas(['automation', 'upload', f.filename, 'empty'], 'build-pane')
  assert.equal(result.code, 1, result.stderr)
  assert.equal(result.stdout, '')
  assert.deepEqual(f.received, [])
  assert.equal(f.store.automation.exclusive(f.local), true)
})

test('returning files ignores ambient controller settings and prints native inbox paths as JSON', async (t) => {
  const prefix = String.raw`C:\inbox\12345678_`
  const f = await fixture(t, undefined, prefix)
  const agent = f.start(f.beta.id)
  f.store.automation.take(agent, f.local, true)
  const result = await f.canvas(
    ['automation', 'upload', '--json', 'empty', f.filename],
    'build-pane',
    { CANVAS_AUTOMATION_SESSION: 'unrelated' },
  )
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), { paths: [prefix + 'empty', prefix + f.filename] })
})

test('the destination can disable automation independently of the origin', async (t) => {
  const f = await fixture(t)
  const agent = f.start(f.connection.id)
  f.store.automation.take(agent, f.remote, true)
  f.store.saveConnection({ ...f.beta, cli: { automation: false } })
  const result = await f.canvas([
    'automation',
    'terminals',
    'upload',
    f.remote.terminalId,
    f.filename,
    '--session',
    agent.id,
  ])
  assert.equal(result.code, 1, result.stderr)
  assert.deepEqual(f.received, [])
})
