import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { chmod, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { duplexPair } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { setMachines, type Machines } from './machine.ts'
import { connectionIdOf } from './model.ts'
import { storedBlobs } from './test-blobs.ts'
import { ConnectionOffline } from './connect.ts'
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
  const start = (connectionId: string, name = 'builder') =>
    f.store.automation.start(name, connectionId, undefined, undefined, '')
  const payload = randomBytes(240_007)
  const filename = 'build 输出.bin'
  await writeFile(join(f.work, filename), payload)
  await writeFile(join(f.work, 'empty'), '')
  const received: { id: string; name: string; bytes: Buffer }[] = []
  const refuse = { on: false, offline: false }
  const machine: Pick<Machines, 'stream'> = {
    async stream(connection, request) {
      assert.equal(request.kind, 'inbox')
      if (refuse.offline) throw new ConnectionOffline()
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
        if (refuse.on) {
          if (!seen) {
            seen += chunk.length
            inbox.end(JSON.stringify({ error: 'disk full' }) + '\n')
            setTimeout(() => server.destroy(), 20)
          }
          return
        }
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
  return { ...f, beta, local, remote, start, payload, filename, received, refuse }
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
  assert.match(held.stderr, /take this terminal over first/u)
  const free = await f.canvas(['automation', 'upload', f.filename], 'build-pane')
  assert.equal(free.code, 1, free.stderr)
  assert.match(free.stderr, /currently under automation control/u)
  assert.deepEqual(f.received, [])
})

test('upload refusals name an ended session or the session holding the terminal', async (t) => {
  const f = await fixture(t)
  const agent = f.start(f.connection.id)
  const other = f.start(f.connection.id, 'other')
  f.store.automation.setPreset(agent.id, 'unsafe')
  f.store.automation.take(other, f.remote, true)
  const taken = await f.canvas([
    'automation',
    'terminals',
    'upload',
    f.remote.terminalId,
    f.filename,
    '--session',
    agent.id,
  ])
  assert.equal(taken.code, 1, taken.stderr)
  assert.match(taken.stderr, /taken over by "other"/u)
  f.automation.revoke(other.id)
  const ended = await f.canvas([
    'automation',
    'terminals',
    'upload',
    f.remote.terminalId,
    f.filename,
    '--session',
    other.id,
  ])
  assert.equal(ended.code, 1, ended.stderr)
  assert.match(ended.stderr, /this automation session has ended: a person ended it in Canvas/u)
  assert.deepEqual(f.received, [])
})

test('an upload follows a symlink under the given name and refuses a name the inbox cannot hold', async (t) => {
  const f = await fixture(t)
  const agent = f.start(f.connection.id)
  f.store.automation.take(agent, f.remote, true)
  await symlink(f.filename, join(f.work, 'link'))
  const linked = await f.canvas([
    'automation',
    'terminals',
    'upload',
    f.remote.terminalId,
    'link',
    '--session',
    agent.id,
  ])
  assert.equal(linked.code, 0, linked.stderr)
  assert.equal(linked.stdout, '/inbox/12345678_link\n')
  assert.deepEqual(f.received, [{ id: f.beta.id, name: 'link', bytes: f.payload }])
  await writeFile(join(f.work, 'a\\b.txt'), 'x')
  const bad = await f.canvas([
    'automation',
    'terminals',
    'upload',
    f.remote.terminalId,
    'a\\b.txt',
    '--session',
    agent.id,
  ])
  assert.equal(bad.code, 1, bad.stderr)
  assert.match(bad.stderr, /the inbox cannot accept this file name or size/u)
  assert.equal(f.received.length, 1)
})

test('a missing or unreadable file is named, and --json reports files already delivered', async (t) => {
  const f = await fixture(t)
  const agent = f.start(f.connection.id)
  f.store.automation.take(agent, f.remote, true)
  const missing = await f.canvas([
    'automation',
    'terminals',
    'upload',
    f.remote.terminalId,
    'missing',
    '--session',
    agent.id,
  ])
  assert.equal(missing.code, 1, missing.stderr)
  assert.match(missing.stderr, /cannot read "missing"/u)
  await writeFile(join(f.work, 'secret'), 'x')
  await chmod(join(f.work, 'secret'), 0)
  const partial = await f.canvas([
    'automation',
    'terminals',
    'upload',
    f.remote.terminalId,
    'empty',
    'secret',
    '--json',
    '--session',
    agent.id,
  ])
  assert.equal(partial.code, 1, partial.stderr)
  assert.match(partial.stderr, /cannot read "secret"/u)
  assert.deepEqual(JSON.parse(partial.stdout), { paths: ['/inbox/12345678_empty'] })
  assert.deepEqual(f.received, [{ id: f.beta.id, name: 'empty', bytes: Buffer.alloc(0) }])
})

test('a takeover stays held while one file streams longer than the idle limit', async (t) => {
  const f = await fixture(t, () => {
    f.store.db.prepare('UPDATE automation_takeovers SET active_at = 0').run()
    f.automation.sweep()
  })
  const agent = f.start(f.connection.id)
  f.store.automation.take(agent, f.remote, true)
  const result = await f.canvas([
    'automation',
    'terminals',
    'upload',
    f.remote.terminalId,
    f.filename,
    '--session',
    agent.id,
  ])
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(f.received, [{ id: f.beta.id, name: f.filename, bytes: f.payload }])
  assert.equal(f.store.automation.takeover(f.remote)?.sessionId, agent.id)
})

test('a refused file stops the transfer with its reason and leaves a failed operation', async (t) => {
  const f = await fixture(t)
  const agent = f.start(f.connection.id)
  f.store.automation.take(agent, f.remote, true)
  await writeFile(join(f.work, 'big'), randomBytes(24_000_000))
  f.refuse.on = true
  const result = await f.canvas([
    'automation',
    'terminals',
    'upload',
    f.remote.terminalId,
    'big',
    '--session',
    agent.id,
  ])
  assert.equal(result.code, 1, result.stderr)
  assert.match(result.stderr, /file transfer interrupted or refused by the receiving machine/u)
  assert.doesNotMatch(result.stderr, /Canvas connection closed/u)
  assert.deepEqual(f.received, [])
  const failed = f.store.automation.log
    .timeline(agent.id)
    .find(
      (row) =>
        row.kind === 'event' &&
        row.event === 'operation' &&
        row.operation === 'terminals.upload' &&
        row.result === 'failed',
    )
  assert.ok(failed, 'the timeline records the file that did not land')
})

test('an uploaded name is recorded as readable text', async (t) => {
  const f = await fixture(t)
  const agent = f.start(f.connection.id)
  f.store.automation.take(agent, f.remote, true)
  await writeFile(join(f.work, 'x\u202egnp.exe'), 'x')
  const result = await f.canvas([
    'automation',
    'terminals',
    'upload',
    f.remote.terminalId,
    'x\u202egnp.exe',
    '--session',
    agent.id,
  ])
  assert.equal(result.code, 0, result.stderr)
  const row = f.store.automation.log
    .timeline(agent.id)
    .find(
      (row) =>
        row.kind === 'event' && row.event === 'operation' && row.operation === 'terminals.upload',
    )
  assert.ok(row?.kind === 'event' && row.event === 'operation')
  assert.equal(row.label, 'x gnp.exe')
})

test('taking a terminal back mid-transfer stops the upload before the next file', async (t) => {
  const f = await fixture(t, () => f.automation.setExclusive(f.local, true))
  const agent = f.start(f.beta.id)
  f.store.automation.take(agent, f.local, true)
  const result = await f.canvas(['automation', 'upload', f.filename, 'empty'], 'build-pane')
  assert.equal(result.code, 1, result.stderr)
  assert.match(result.stderr, /a person took this terminal back in Canvas/u)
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
  assert.match(result.stderr, /automation is off for one of these connections/u)
  assert.deepEqual(f.received, [])
})

test('switching automation off on the destination mid-transfer stops the upload', async (t) => {
  const f = await fixture(t, () =>
    f.store.saveConnection({ ...f.beta, cli: { automation: false } }),
  )
  const agent = f.start(f.connection.id)
  f.store.automation.take(agent, f.remote, true)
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
  assert.match(result.stderr, /automation is off for one of these connections/u)
  assert.deepEqual(f.received, [])
})

test('an upload to a machine with no canvas connect names canvas connect', async (t) => {
  const f = await fixture(t)
  const agent = f.start(f.connection.id)
  f.store.automation.take(agent, f.remote, true)
  f.refuse.offline = true
  const outbound = await f.canvas([
    'automation',
    'terminals',
    'upload',
    f.remote.terminalId,
    f.filename,
    '--session',
    agent.id,
  ])
  assert.equal(outbound.code, 1, outbound.stderr)
  assert.match(outbound.stderr, /receiving machine is not running canvas connect/u)
  const controller = f.start(f.beta.id)
  f.store.automation.take(controller, f.local, true)
  const inbound = await f.canvas(['automation', 'upload', f.filename], 'build-pane')
  assert.equal(inbound.code, 1, inbound.stderr)
  assert.match(inbound.stderr, /receiving machine is not running canvas connect/u)
  assert.deepEqual(f.received, [])
})
