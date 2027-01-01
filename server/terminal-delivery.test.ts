import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { duplexPair } from 'node:stream'
import { AssetStore } from './assets.ts'
import { Events } from './channels.ts'
import { RequestError } from './errors.ts'
import { setMachines, type Machines } from './machine.ts'
import { Store } from './state.ts'
import { testApp } from './test-app.ts'
import { createTestConnection, createTestRuntime } from './test-runtime.ts'

interface Received {
  name: string
  size: number
  bytes: Buffer
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-delivery-'))
  const store = new Store(join(dir, 'canvas.db'))
  const assets = new AssetStore(dir, store)
  store.access.addSession('session')
  t.after(async () => {
    setMachines(undefined)
    await assets.close()
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  const connection = createTestConnection(store)
  const runtime = createTestRuntime(store, connection)
  const terminalId = store.directory.register(runtime.id, 'space', 'build', 'Build')
  const received: Received[] = []
  const refuse = { error: undefined as string | undefined }
  const machine: Pick<Machines, 'stream'> = {
    async stream(_connection, request) {
      assert.equal(request.kind, 'inbox')
      const [server, inbox] = duplexPair()
      const chunks: Buffer[] = []
      let seen = 0
      const finish = () =>
        inbox.end(
          JSON.stringify(
            refuse.error ? { error: refuse.error } : { path: `/inbox/${request.name}` },
          ) + '\n',
        )
      if (!request.size) setImmediate(finish)
      inbox.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
        seen += chunk.length
        if (seen >= request.size) {
          if (!refuse.error)
            received.push({ name: request.name, size: request.size, bytes: Buffer.concat(chunks) })
          finish()
        }
      })
      return server
    },
  }
  setMachines(machine as Machines)
  const pastes: { terminalId: string; segments: unknown }[] = []
  const pasteError = { value: undefined as Error | undefined }
  const app = testApp(store, {
    assets,
    terminals: {
      notifications: new Events(),
      paste: async (id: string, segments: unknown) => {
        pastes.push({ terminalId: id, segments })
        if (pasteError.value) throw pasteError.value
      },
    } as never,
  })
  const headers = { Host: 'localhost', Authorization: 'Bearer session' }
  const json = (path: string, body: unknown) =>
    app.request(`http://localhost${path}`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const inbox = (id: string, name: string, bytes: Buffer, size = bytes.length) =>
    app.request(
      `http://localhost/api/terminals/${id}/inbox?name=${encodeURIComponent(name)}&size=${size}`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(bytes),
      },
    )
  return { store, assets, terminalId, received, refuse, pastes, pasteError, app, json, inbox }
}

test('a file uploads into the machine inbox and answers with its path', async (t) => {
  const f = await fixture(t)
  const bytes = Buffer.from('hello inbox')
  const response = await f.inbox(f.terminalId, "O'Brien 说明.txt", bytes)
  assert.equal(response.status, 201)
  assert.deepEqual(await response.json(), { path: "/inbox/O'Brien 说明.txt" })
  assert.deepEqual(f.received, [{ name: "O'Brien 说明.txt", size: bytes.length, bytes }])
})

test('the inbox route refuses bad names, bad sizes and a closed window', async (t) => {
  const f = await fixture(t)
  const bad = await f.inbox(f.terminalId, '../escape', Buffer.alloc(0))
  assert.equal(bad.status, 400)
  assert.deepEqual(await bad.json(), { error: 'invalidFile' })
  const mismatch = await f.inbox(f.terminalId, 'a.txt', Buffer.from('long'), 2)
  assert.equal(mismatch.status, 400)
  assert.deepEqual(await mismatch.json(), { error: 'sizeMismatch' })
  const missing = await f.inbox('missing-window', 'a.txt', Buffer.alloc(0))
  assert.equal(missing.status, 404)
  assert.deepEqual(await missing.json(), { error: 'Window not found' })
  f.refuse.error = 'disk full'
  const refused = await f.inbox(f.terminalId, 'a.txt', Buffer.alloc(0))
  assert.equal(refused.status, 409)
  assert.deepEqual(await refused.json(), { error: 'failed' })
})

test('a composer attachment streams into the inbox only when that draft holds it', async (t) => {
  const f = await fixture(t)
  const bytes = Buffer.from('report bytes')
  const upload = await f.assets.begin({ filename: 'report.pdf', size: bytes.length })
  await upload.write(bytes)
  const attachment = await upload.complete({ composer: { terminalId: f.terminalId } })
  const ok = await f.json(`/api/terminals/${f.terminalId}/inbox/asset`, { assetId: attachment.id })
  assert.equal(ok.status, 201)
  assert.deepEqual(await ok.json(), { path: '/inbox/report.pdf' })
  assert.deepEqual(f.received, [{ name: 'report.pdf', size: bytes.length, bytes }])

  const other = await f.assets.begin({ filename: 'other.pdf', size: 1 })
  await other.write(Buffer.from('x'))
  const foreign = await other
    .complete({ composer: { terminalId: 'elsewhere' } })
    .catch(() => undefined)
  if (foreign) {
    const denied = await f.json(`/api/terminals/${f.terminalId}/inbox/asset`, {
      assetId: foreign.id,
    })
    assert.equal(denied.status, 404)
  }
  const unknown = await f.json(`/api/terminals/${f.terminalId}/inbox/asset`, { assetId: 'nope' })
  assert.equal(unknown.status, 404)
})

test('paste writes text through the terminal manager and reports refusals', async (t) => {
  const f = await fixture(t)
  const ok = await f.json(`/api/terminals/${f.terminalId}/paste`, {
    text: "'/inbox/a.txt' ",
    file: true,
  })
  assert.equal(ok.status, 204)
  assert.deepEqual(f.pastes, [
    { terminalId: f.terminalId, segments: [{ text: "'/inbox/a.txt' ", file: true }] },
  ])
  const empty = await f.json(`/api/terminals/${f.terminalId}/paste`, { text: '' })
  assert.equal(empty.status, 400)
  const tooLarge = await f.json(`/api/terminals/${f.terminalId}/paste`, {
    text: 'é'.repeat(600 * 1000),
  })
  assert.equal(tooLarge.status, 413)
  assert.deepEqual(await tooLarge.json(), { error: 'tooLarge' })
  const tooLong = await f.json(`/api/terminals/${f.terminalId}/paste`, {
    text: 'x'.repeat(1024 * 1024 + 1),
  })
  assert.equal(tooLong.status, 400)
  f.pasteError.value = new Error('takenOver')
  const taken = await f.json(`/api/terminals/${f.terminalId}/paste`, { text: 'ls' })
  assert.equal(taken.status, 409)
  assert.deepEqual(await taken.json(), { error: 'takenOver' })
  f.pasteError.value = new RequestError(409, 'Open this window first')
  const closed = await f.json(`/api/terminals/${f.terminalId}/paste`, { text: 'ls' })
  assert.equal(closed.status, 409)
  assert.deepEqual(await closed.json(), { error: 'Open this window first' })
})
