import { afterEach, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { duplexPair, type Duplex } from 'node:stream'
import WebSocket, { createWebSocketStream, WebSocketServer } from 'ws'
import { inboxDirectory, removeInboxFiles, writeInboxFile } from '../cli/internal/inbox.ts'
import { CONNECT_PATH } from '../shared/connect.ts'
import { setMachines, type Machines } from './machine.ts'
import { writeInboxFile as sendInboxFile } from './inbox.ts'

const home = process.env.HOME
afterEach(() => void (process.env.HOME = home))

/** The machine-side inbox writer, in its own private HOME. */
async function machineInbox(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-inbox-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  process.env.HOME = join(root, 'home')
  const inbox = inboxDirectory()
  assert(inbox.startsWith(root), 'never the real inbox')
  return { root, inbox, files: () => readdir(inbox).catch(() => []) }
}
async function* chunks(bytes: Buffer, size = 17003) {
  for (let offset = 0; offset < bytes.length; offset += size)
    yield bytes.subarray(offset, offset + size)
}
const write = (name: string, bytes: Buffer, size = bytes.length) =>
  writeInboxFile(name, size, chunks(bytes))

test('inbox writes preserve quoted Unicode names, arbitrary bytes and private permissions', async (t) => {
  const { inbox, files } = await machineInbox(t)
  const name = "原始 O'Brian (final).bin",
    bytes = randomBytes(300_000)
  const path = await write(name, bytes)
  assert.match(basename(path), /^[a-f0-9]{8}_/u)
  assert.equal(basename(path).slice(9), name)
  assert.equal(dirname(path), inbox)
  assert.deepEqual(await readFile(path), bytes)
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  assert.equal((await stat(inbox)).mode & 0o777, 0o700)
  assert.deepEqual(await files(), [basename(path)])
  await removeInboxFiles([path])
  assert.deepEqual(await files(), [])
})

test('unsafe names, impossible sizes and streams of another length leave nothing behind', async (t) => {
  const { files } = await machineInbox(t)
  const empty = Buffer.alloc(0)
  for (const name of [
    '',
    '../escape',
    'part/name',
    'part\\name',
    '.',
    '..',
    'line\nname',
    'x'.repeat(247),
  ])
    await assert.rejects(write(name, empty), JSON.stringify(name))
  for (const size of [-1, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(write('file', empty, size), String(size))
  await assert.rejects(write('short.bin', Buffer.from('short'), 10))
  await assert.rejects(write('long.bin', Buffer.from('oversized'), 1))
  async function* interrupted() {
    yield Buffer.alloc(65536, 7)
    throw new Error('stream broke')
  }
  await assert.rejects(writeInboxFile('cancel.bin', 131072, interrupted()), /stream broke/u)
  assert.deepEqual(await files(), [])
})

test('files of one name are kept apart, empty ones too, and removing them twice is safe', async (t) => {
  const { files } = await machineInbox(t)
  const paths: string[] = []
  for (const content of ['', 'first', 'second']) {
    const path = await write('same.txt', Buffer.from(content))
    paths.push(path)
    assert.equal(await readFile(path, 'utf8'), content)
  }
  assert.equal(new Set(paths).size, 3)
  await removeInboxFiles(paths)
  await removeInboxFiles(paths)
  assert.deepEqual(await files(), [])
})

test('inbox cleanup cannot target paths outside its private directory', async (t) => {
  const { root, inbox } = await machineInbox(t)
  const kept = await write('keep.txt', Buffer.alloc(0))
  const outside = join(root, 'outside.txt')
  await writeFile(outside, 'untouched')
  await assert.rejects(removeInboxFiles([outside]))
  const link = join(inbox, 'deadbeef_link.txt')
  await symlink(outside, link)
  await assert.rejects(removeInboxFiles([link]))
  assert.equal(await readFile(outside, 'utf8'), 'untouched')
  assert.equal((await stat(kept)).size, 0)
})

test('an upload over a dial-back socket completes without a half-close', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-inbox-ws-')),
    endpoint = join(root, 'connect.sock'),
    landed = join(root, 'inbox', 'abcd1234_upload.bin'),
    payload = randomBytes(70_001)
  const http = createHttpServer(),
    wss = new WebSocketServer({ server: http, path: CONNECT_PATH })
  await new Promise<void>((resolve) => http.listen(endpoint, resolve))
  t.after(async () => {
    setMachines(undefined)
    for (const client of wss.clients) client.terminate()
    wss.close()
    http.closeAllConnections()
    http.close()
    await rm(root, { recursive: true, force: true })
  })
  // The machine side: name the stream, then read exactly the declared bytes and answer on the
  // same socket, as the CLI does. A WebSocket has no half-close, so the server never ends first.
  const received: Buffer[] = []
  wss.once('connection', (socket) => {
    let frames = 0
    socket.on('message', () => {
      if (++frames !== 2) return
      const stream = createWebSocketStream(socket, { autoDestroy: true })
      let seen = 0
      stream.on('data', (chunk: Buffer) => {
        received.push(chunk)
        seen += chunk.length
        if (seen < payload.length) return
        stream.end(JSON.stringify({ path: landed }) + '\n')
      })
    })
  })
  setMachines({
    stream: async (_connection: unknown, request: { kind: string }) => {
      assert.equal(request.kind, 'inbox')
      const socket = new WebSocket(`ws://localhost${CONNECT_PATH}`, {
        createConnection: () => createConnection(endpoint),
      })
      await new Promise<void>((resolve, reject) => {
        socket.once('open', () => resolve())
        socket.once('error', reject)
      })
      socket.send(JSON.stringify({ type: 'auth', token: 'fixture' }))
      socket.send(JSON.stringify({ type: 'stream', id: 'inbox-stream' }))
      return createWebSocketStream(socket, { autoDestroy: true })
    },
  } as unknown as Machines)
  const progress: number[] = []
  async function* bytes() {
    yield payload.subarray(0, 30_000)
    yield payload.subarray(30_000)
  }
  const path = await sendInboxFile(
    { id: 'fixture', name: 'Fixture', transport: 'local' },
    { name: 'upload.bin', size: payload.length },
    bytes(),
    new AbortController().signal,
    (sent) => progress.push(sent),
  )
  assert.equal(path, landed)
  assert.deepEqual(Buffer.concat(received), payload)
  assert.deepEqual(progress, [30_000, payload.length])
})

test('an upload that pauses for backpressure leaves no listeners behind', async (t) => {
  const size = 200 * 65536
  let stream!: Duplex
  setMachines({
    async stream() {
      const [server, inbox] = duplexPair()
      stream = server
      let seen = 0
      inbox.on('data', (chunk: Buffer) => {
        seen += chunk.length
        if (seen >= size) inbox.end(JSON.stringify({ path: '/inbox/12345678_flow.bin' }) + '\n')
      })
      return server
    },
  } as unknown as Machines)
  t.after(() => setMachines(undefined))
  async function* chunks() {
    for (let i = 0; i < 200; i++) yield Buffer.alloc(65536, 7)
  }
  const path = await sendInboxFile(
    { id: 'fixture', name: 'Fixture', transport: 'local' },
    { name: 'flow.bin', size },
    chunks(),
    new AbortController().signal,
    () => {},
  )
  assert.equal(path, '/inbox/12345678_flow.bin')
  assert.equal(stream.listenerCount('close'), 1)
  assert.equal(stream.listenerCount('error'), 1)
})
