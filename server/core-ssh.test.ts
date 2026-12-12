// The Core adapter over a machine's streams. An SSH machine differs from a local one only in how
// `canvas connect` is started there: discovery is one machine request, and every RPC connection is
// one stream the machine dials back. There is no server-side forwarding to test.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:net'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import type { Duplex } from 'node:stream'
import { duplexPair } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CoreRpc } from './core/rpc.ts'
import { listResources, nativeSocketForRuntime, probeRuntime, runtimeSockets } from './runtimes.ts'
import { releaseConnection } from './lifecycle.ts'
import type { Connection } from './state.ts'
import { testConnectionId } from './test-ids.ts'
import { testRuntimeConnection } from './test-runtime.ts'
import { stubMachines } from './test-machines.ts'

const hello = {
  generation: 1,
  version: '0.1.23',
  core: { id: 'core-fixture', name: 'fixture' },
  framed: true,
  methods: ['server.status', 'terminal.list', 'terminal.attach', 'events.subscribe', 'doc.get'],
  features: ['framed', 'attach', 'events', 'resize_notifications'],
}

/** What Core answers the reads a listing makes; everything else is an unknown method. */
const replies: Record<string, Record<string, unknown>> = {
  'server.status': { result: { core: { id: 'core-fixture', name: 'fixture' }, version: '0.1.23' } },
  'terminal.list': { result: { terminals: [] } },
  'doc.get': { result: { version: 0, value: { spaces: [] } } },
}

/** Core's newline hello, then its framed JSON-RPC, as the native server speaks it. */
function serveCore(socket: Duplex) {
  let input = Buffer.alloc(0)
  let framed = false
  socket.on('error', () => {})
  socket.on('data', (value) => {
    input = Buffer.concat([input, Buffer.from(value)])
    if (!framed) {
      const end = input.indexOf(10)
      if (end < 0) return
      const request = JSON.parse(input.subarray(0, end).toString())
      assert.equal(request.method, 'hello')
      input = input.subarray(end + 1)
      socket.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: hello }) + '\n')
      framed = true
    }
    while (input.length >= 9) {
      const length = input.readUInt32LE(5)
      if (input.length < 9 + length) break
      const request = JSON.parse(input.subarray(9, 9 + length).toString())
      input = input.subarray(9 + length)
      const answer = replies[request.method] ?? {
        error: { code: -32601, message: `Unknown method ${request.method}` },
      }
      const data = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...answer }))
      const head = Buffer.alloc(9)
      head.writeUInt32LE(0)
      head[4] = 0
      head.writeUInt32LE(data.length, 5)
      socket.write(Buffer.concat([head, data]))
    }
  })
}

const listening = (server: Server, path: string) =>
  new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => {
      server.off('error', reject)
      resolve()
    })
  })

test('a machine stream says hello at once, not on a connect event', async () => {
  // A WebSocket-backed stream has no `connecting` state and never emits `connect`; it is open now.
  const [client, host] = duplexPair()
  serveCore(host)
  const rpc = await CoreRpc.connectSocket(client)
  assert.deepEqual(
    [rpc.hello.version, rpc.hello.core.id],
    ['0.1.23', 'core-fixture'],
    'the stream was ready to speak before the peer answered',
  )
  rpc.close()
  host.destroy()
})

test('the Core adapter discovers, probes and lists through machine streams', async (t) => {
  // Discovery canonicalizes: keep the fixture's path canonical from the start.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'canvas-core-machine-')))
  const socket = join(root, 'core.sock')
  const server = createServer(serveCore)
  await listening(server, socket)
  const machine = stubMachines()
  const connection: Connection = { id: testConnectionId(), name: 'Core', transport: 'local' }
  const runtime = testRuntimeConnection(connection, { runtime: 'hc', herdrSocket: socket })
  t.after(async () => {
    releaseConnection(connection.id)
    machine.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })
  assert.notEqual(runtime.id, connection.id, 'a runtime is not its connection')
  machine.requests.length = 0

  assert.deepEqual(await runtimeSockets(runtime), [socket])
  assert.equal(await nativeSocketForRuntime(runtime), socket)
  assert.deepEqual(await probeRuntime(runtime), { status: 'online', serverVersion: '0.1.23' })
  const listing = await listResources(runtime)
  assert.deepEqual([listing.status, listing.bootId, listing.spaces], ['online', 'core-fixture', []])
  // Every ask went to the connection the runtime belongs to, and every RPC connection was a stream.
  assert(machine.requests.length >= 1)
  assert(machine.requests.every(({ connectionId }) => connectionId === connection.id))
  assert(machine.streams.length >= 2)
  assert(
    machine.streams.every(
      ({ connectionId, request }) =>
        connectionId === connection.id && request.kind === 'socket' && request.path === socket,
    ),
  )
  // A machine with no Core at that address is offline, not an error of the adapter.
  const missing = testRuntimeConnection(connection, {
    runtime: 'hc',
    herdrSocket: join(root, 'missing.sock'),
  })
  assert.deepEqual(await probeRuntime(missing), { status: 'offline' })
})
