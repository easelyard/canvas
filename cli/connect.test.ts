import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import { pairCanvas, pairUrl, serveConnection } from './connect.ts'

const token = 'A'.repeat(43)

test('pair URLs keep their endpoint and require one opaque token', () => {
  assert.deepEqual(pairUrl(`https://canvas.example/workspace/?token=${token}`), {
    endpoint: 'https://canvas.example/workspace',
    token,
  })
  for (const url of [
    `https://canvas.example/?token=${token}&other=value`,
    `https://canvas.example/?token=short`,
    `https://user:password@canvas.example/?token=${token}`,
    `https://canvas.example/?token=${token}#fragment`,
  ])
    assert.throws(() => pairUrl(url))
})

test('pairing validates the Canvas response and saves the credential privately', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'canvas-connect-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const configFile = join(directory, 'config', 'connect.json')
  let request: RequestInit | undefined
  const paired = await pairCanvas(`https://canvas.example/?token=${token}`, {
    configFile,
    fetch: async (_input, init) => {
      request = init
      return Response.json({ connectionId: 'cnx_abcdefghijkl', name: 'Laptop' })
    },
  })
  assert.equal(request?.method, 'POST')
  assert.equal(new Headers(request?.headers).get('Authorization'), `Bearer ${token}`)
  assert.deepEqual(JSON.parse(await readFile(configFile, 'utf8')), paired)
  assert.deepEqual(paired, {
    endpoint: 'https://canvas.example',
    token,
    connectionId: 'cnx_abcdefghijkl',
    name: 'Laptop',
  })
  await assert.rejects(
    pairCanvas(`https://canvas.example/?token=${token}`, {
      configFile,
      fetch: async () => new Response('{}', { status: 401 }),
    }),
    /rejected/u,
  )
})

test('a connected machine runs internal operations and streams their input and output', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'canvas-connect-exec-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const entry = join(directory, 'internal.mjs')
  await writeFile(
    entry,
    `let input='';process.stdin.on('data',chunk=>input+=chunk);process.stdin.on('end',()=>{process.stdout.write(input.toUpperCase());process.stderr.write('operation warning\\n')})`,
  )

  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => (resolveDone = resolve))
  const stdout: Buffer[] = []
  const stderr: Buffer[] = []
  server.on('connection', (socket) => {
    socket.on('message', (data, binary) => {
      if (binary) {
        const frame = Buffer.from(data as Buffer)
        assert.equal(frame.readUInt32BE(0), 7)
        if (frame[4] === 1) stdout.push(frame.subarray(5))
        else if (frame[4] === 2) stderr.push(frame.subarray(5))
        else assert.fail('unexpected binary lane')
        return
      }
      const message = JSON.parse(data.toString()) as Record<string, unknown>
      if (message.type === 'auth') {
        socket.send(JSON.stringify({ type: 'ready', connectionId: 'cnx_abcdefghijkl' }))
        socket.send(
          JSON.stringify({
            type: 'exec',
            id: 7,
            operation: 'read-file',
            args: ['/fixture/file'],
          }),
        )
        socket.send(binaryFrame(7, 3, Buffer.from('payload')))
        socket.send(JSON.stringify({ type: 'stream-end', id: 7 }))
      }
      if (message.type === 'exec-exit' && typeof message.id === 'number') {
        assert.equal(message.id, 7)
        assert.equal(message.code, 0)
        assert.equal(Buffer.concat(stdout).toString(), 'PAYLOAD')
        assert.equal(Buffer.concat(stderr).toString(), 'operation warning\n')
        resolveDone()
      }
    })
  })
  t.after(async () => {
    for (const socket of server.clients) socket.terminate()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  const controller = new AbortController()
  const client = serveConnection(
    {
      endpoint: `http://127.0.0.1:${address.port}/mounted`,
      token,
      connectionId: 'cnx_abcdefghijkl',
      name: 'Laptop',
    },
    { signal: controller.signal, entry },
  )
  await Promise.race([
    done,
    new Promise<never>((_resolve, reject) =>
      setTimeout(() => reject(new Error('exec timed out')), 5000),
    ),
  ])
  assert.equal(server.clients.size, 1)
  controller.abort()
  assert.equal(await client, 'closed')
})

test('a connected machine proxies runtime Unix socket bytes both ways', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'canvas-connect-socket-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'native.sock')
  const native = createServer((socket) => {
    socket.on('data', (bytes) => socket.write(bytes.toString().toUpperCase()))
  })
  native.listen(path)
  await once(native, 'listening')
  t.after(() => native.close())

  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => (resolveDone = resolve))
  server.on('connection', (websocket) => {
    websocket.on('message', (data, binary) => {
      if (binary) {
        const frame = Buffer.from(data as Buffer)
        assert.equal(frame.readUInt32BE(0), 9)
        assert.equal(frame[4], 0)
        assert.equal(frame.subarray(5).toString(), 'HELLO')
        resolveDone()
        return
      }
      const message = JSON.parse(data.toString())
      if (message.type === 'auth') {
        websocket.send(JSON.stringify({ type: 'ready', connectionId: 'cnx_abcdefghijkl' }))
        websocket.send(JSON.stringify({ type: 'socket-open', id: 9, path }))
      }
      if (message.type === 'socket-opened') websocket.send(binaryFrame(9, 0, Buffer.from('hello')))
      if (message.type === 'socket-error') assert.fail(String(message.error))
    })
  })
  t.after(async () => {
    for (const socket of server.clients) socket.terminate()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  const controller = new AbortController()
  const client = serveConnection(
    {
      endpoint: `http://127.0.0.1:${address.port}/mounted`,
      token,
      connectionId: 'cnx_abcdefghijkl',
      name: 'Laptop',
    },
    { signal: controller.signal },
  )
  const websocket = await once(server, 'connection').then(([socket]) => socket as WebSocket)
  websocket.on('message', (data, binary) => {
    if (!binary) return
    const frame = Buffer.from(data as Buffer)
    if (frame.readUInt32BE(0) !== 9 || frame[4] !== 0) return
    assert.equal(frame.subarray(5).toString(), 'HELLO')
    resolveDone()
  })
  await Promise.race([
    done,
    new Promise<never>((_resolve, reject) =>
      setTimeout(() => reject(new Error('socket timed out')), 5000),
    ),
  ])
  controller.abort()
  assert.equal(await client, 'closed')
})

const binaryFrame = (id: number, lane: number, data: Buffer) => {
  const frame = Buffer.alloc(5 + data.length)
  frame.writeUInt32BE(id, 0)
  frame[4] = lane
  data.copy(frame, 5)
  return frame
}
