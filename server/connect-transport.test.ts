import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { WebSocket, WebSocketServer } from 'ws'
import { ConnectTransport } from './connect-transport.ts'

const frame = (id: number, channel: number, data: Uint8Array) => {
  const bytes = Buffer.alloc(5 + data.byteLength)
  bytes.writeUInt32BE(id, 0)
  bytes[4] = channel
  Buffer.from(data).copy(bytes, 5)
  return bytes
}

async function fixture(t: TestContext, connected: (socket: WebSocket) => void) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  server.on('connection', connected)
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`)
  await once(client, 'open')
  t.after(async () => {
    client.terminate()
    for (const socket of server.clients) socket.terminate()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const transport = new ConnectTransport()
  transport.register('connection', client)
  t.after(() => transport.close())
  return { client, transport }
}

test('exec streams stdin and returns stdout, stderr and exit code', async (t) => {
  let client!: WebSocket
  let input = ''
  const f = await fixture(t, (socket) => {
    client = socket
    socket.on('message', (data, binary) => {
      if (binary) {
        const bytes = Buffer.from(data as Buffer)
        assert.equal(bytes[4], 3)
        input += bytes.subarray(5).toString()
        return
      }
      const message = JSON.parse(data.toString())
      if (message.type === 'exec') {
        assert.deepEqual(message, {
          type: 'exec',
          id: message.id,
          operation: 'read-file',
          args: ['/tmp/a'],
        })
        socket.send(frame(message.id, 1, Buffer.from('file:')))
        socket.send(frame(message.id, 2, Buffer.from('warning')))
      } else if (message.type === 'stream-end') {
        socket.send(JSON.stringify({ type: 'exec-exit', id: message.id, code: 0 }))
      }
    })
  })
  const resultPromise = f.transport.execute('connection', 'read-file', ['/tmp/a'], {
    input: Buffer.from('body'),
  })
  const result = await resultPromise
  assert.deepEqual(result, {
    stdout: Buffer.from('file:'),
    stderr: Buffer.from('warning'),
    code: 0,
  })
  assert.equal(input, 'body')
  assert.equal(client.readyState, WebSocket.OPEN)
})

test('Unix socket streams carry bytes in both directions and close cleanly', async (t) => {
  const f = await fixture(t, (socket) => {
    socket.on('message', (data, binary) => {
      if (binary) {
        const bytes = Buffer.from(data as Buffer)
        const id = bytes.readUInt32BE(0)
        assert.equal(bytes[4], 0)
        socket.send(frame(id, 0, Buffer.from(bytes.subarray(5).toString().toUpperCase())))
        return
      }
      const message = JSON.parse(data.toString())
      if (message.type === 'socket-open')
        socket.send(JSON.stringify({ type: 'socket-opened', id: message.id }))
      if (message.type === 'stream-close')
        socket.send(JSON.stringify({ type: 'stream-close', id: message.id }))
    })
  })
  const socket = await f.transport.openSocket('connection', '/tmp/native.sock')
  const received = once(socket, 'data')
  socket.write('hello')
  assert.deepEqual((await received)[0], Buffer.from('HELLO'))
  const closed = once(socket, 'close')
  socket.destroy()
  await closed
})

test('disconnect rejects pending socket and command requests', async (t) => {
  let client!: WebSocket
  const f = await fixture(t, (socket) => {
    client = socket
    socket.on('message', () => {})
  })
  const opening = f.transport.openSocket('connection', '/tmp/blocked.sock')
  const executing = f.transport.execute('connection', 'check-files', [])
  const opened = assert.rejects(opening, /disconnected/u)
  const exited = assert.rejects(executing, /disconnected/u)
  client.close()
  await Promise.all([opened, exited])
})

test('aborting and timing out commands stop the remote operation', async (t) => {
  const stopped: number[] = []
  const f = await fixture(t, (socket) => {
    socket.on('message', (data, binary) => {
      if (binary) return
      const message = JSON.parse(data.toString())
      if (message.type === 'exec-stop') stopped.push(message.id)
    })
  })
  const controller = new AbortController()
  const aborted = assert.rejects(
    f.transport.execute('connection', 'read-file', [], { signal: controller.signal }),
    /cancelled/u,
  )
  controller.abort(new Error('cancelled'))
  await aborted
  await assert.rejects(
    f.transport.execute('connection', 'read-file', [], { timeoutMs: 1 }),
    /timed out/u,
  )
  await sleep(10)
  assert.equal(stopped.length, 2)
})
