import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket, { createWebSocketStream, WebSocketServer } from 'ws'
import { CONNECT_PATH } from '../shared/connect.ts'
import { setMachines, type Machines } from './machine.ts'
import { writeInboxFile } from './inbox.ts'

const sourceRoot = dirname(dirname(fileURLToPath(import.meta.url)))

/** Runs a script against the machine-side inbox writer, in its own private HOME. */
async function runIsolated(t: TestContext, body: string) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-inbox-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = `
import assert from 'node:assert/strict';
import { readFile, readdir, stat, writeFile, symlink } from 'node:fs/promises';
import { join, basename, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { writeInboxFile, removeInboxFiles } from './cli/internal/inbox.ts';
const root = process.env.CANVAS_INBOX_TEST_ROOT;
const inbox = join(root, 'inbox-home', '.local/share/canvas/inbox');
const connection = { id: 'fixture', name: 'Fixture', runtime: 'herdr', transport: 'local' };
async function* chunks(bytes, size = 17003) { for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size); }
async function* blocked() { yield Buffer.alloc(65536, 7); await new Promise(() => {}); }
${body}
`
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', script],
      {
        cwd: sourceRoot,
        env: {
          PATH: process.env.PATH || '/usr/bin:/bin',
          HOME: join(root, 'inbox-home'),
          LANG: 'C.UTF-8',
          CANVAS_INBOX_TEST_ROOT: root,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('inbox fixture timed out'))
    }, 10_000)
    child.once('error', reject)
    child.once('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error(output || `inbox fixture exited ${code}`))
    })
  })
}

test('inbox writes preserve quoted Unicode names, arbitrary bytes and private permissions', async (t) => {
  await runIsolated(
    t,
    `
const name = "原始 O'Brian (final).bin", bytes = randomBytes(300000);
const path = await writeInboxFile(name, bytes.length, chunks(bytes));
assert.match(basename(path), /^[a-f0-9]{8}_/);
assert.equal(basename(path).slice(9), name);
assert.equal(dirname(path), inbox);
assert.deepEqual(await readFile(path), bytes);
assert.equal((await stat(path)).mode & 0o777, 0o600);
assert.equal((await stat(inbox)).mode & 0o777, 0o700);
assert.equal((await readdir(inbox)).some(name => name.endsWith('.part')), false);
await removeInboxFiles([path]);
assert.deepEqual(await readdir(inbox), []);
for (const [badName, size] of [
  ['', 0], ['../escape', 0], ['part/name', 0], ['part\\\\name', 0],
  ['.', 0], ['..', 0], ['line\\nname', 0], ['x'.repeat(247), 0],
  ['file', -1], ['file', Infinity], ['file', 0.5], ['file', Number.MAX_SAFE_INTEGER + 1],
]) await assert.rejects(writeInboxFile(badName, size, chunks(Buffer.alloc(0))));
assert.deepEqual(await readdir(inbox), [], 'invalid names and sizes leave nothing behind');
`,
  )
})

test('inbox handles empty files and independently prefixes duplicate original names', async (t) => {
  await runIsolated(
    t,
    `
const paths = [];
for (const content of [Buffer.alloc(0), Buffer.from('first'), Buffer.from('second')]) {
  const path = await writeInboxFile('same.txt', content.length, chunks(content));
  paths.push(path);
  assert.deepEqual(await readFile(path), content);
}
assert.equal(new Set(paths).size, 3);
await removeInboxFiles(paths);
await removeInboxFiles(paths);
assert.deepEqual(await readdir(inbox), []);
`,
  )
})

test('inbox rejects short and oversized streams and leaves nothing behind', async (t) => {
  await runIsolated(
    t,
    `
for (const [declared, bytes] of [[10, Buffer.from('short')], [1, Buffer.from('oversized')]])
  await assert.rejects(writeInboxFile('bad.bin', declared, chunks(bytes)));
assert.deepEqual(await readdir(inbox).catch(() => []), []);
`,
  )
})

test('an interrupted upload removes its partial file', async (t) => {
  await runIsolated(
    t,
    `
async function* interrupted() {
  yield Buffer.alloc(65536, 7);
  throw new Error('stream broke');
}
await assert.rejects(writeInboxFile('cancel.bin', 131072, interrupted()));
assert.deepEqual(await readdir(inbox).catch(() => []), []);
`,
  )
})

test('inbox cleanup cannot target paths outside its private directory', async (t) => {
  await runIsolated(
    t,
    `
const empty = await writeInboxFile('keep.txt', 0, chunks(Buffer.alloc(0)));
const outside = join(root, 'outside.txt');
await writeFile(outside, 'untouched');
await assert.rejects(removeInboxFiles([outside]));
assert.equal(await readFile(outside, 'utf8'), 'untouched');
const link = join(inbox, 'deadbeef_link.txt');
await symlink(outside, link);
await assert.rejects(removeInboxFiles([link]));
assert.equal(await readFile(outside, 'utf8'), 'untouched');
assert.equal((await stat(empty)).size, 0);
`,
  )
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
  let answer: (value: string) => void = () => {}
  const replied = new Promise<void>((resolve) => (answer = () => resolve()))
  const received: Buffer[] = []
  wss.once('connection', (socket) => {
    let framed = 0,
      reader: ReturnType<typeof createWebSocketStream> | undefined
    socket.on('message', () => {
      if (++framed < 2 || reader) return
      const stream = (reader = createWebSocketStream(socket, { autoDestroy: true }))
      let seen = 0
      stream.on('data', (chunk: Buffer) => {
        received.push(chunk)
        seen += chunk.length
        if (seen < payload.length) return
        stream.end(JSON.stringify({ path: landed }) + '\n')
        answer('')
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
  const path = await writeInboxFile(
    { id: 'fixture', name: 'Fixture', transport: 'local' },
    { name: 'upload.bin', size: payload.length },
    bytes(),
    new AbortController().signal,
    (sent) => progress.push(sent),
  )
  await replied
  assert.equal(path, landed)
  assert.deepEqual(Buffer.concat(received), payload)
  assert.deepEqual(progress, [30_000, payload.length])
})
