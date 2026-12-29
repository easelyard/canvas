import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import type { AddressInfo } from 'node:net'
import { proxyRequest, proxyUpgrade, refuseUpgrade, returnedHeaders } from './http-proxy.ts'

// A reset socket raises its error on the server; an unhandled one ends the process.
test('a client that resets while its upgrade is refused ends alone', async (t) => {
  const server = createServer()
  server.on('upgrade', (_request, socket) => refuseUpgrade(socket, '401 Unauthorized'))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  for (let i = 0; i < 100; i++) {
    await new Promise<void>((resolve) => {
      const client = connect(port, '127.0.0.1', () => {
        client.write(
          'GET /api/terminal HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
        )
        client.resetAndDestroy()
        resolve()
      })
      client.on('error', () => resolve())
      client.on('close', () => resolve())
    })
  }
  assert.equal(server.listening, true)
})

test('a service cannot set headers that belong to the Canvas origin', () => {
  assert.deepEqual(
    returnedHeaders({
      'content-type': 'text/plain',
      'strict-transport-security': 'max-age=1',
      nel: '{"report_to":"x"}',
      'report-to': '{}',
      'reporting-endpoints': 'x="https://a"',
      'set-cookie': ['a=b'],
      'clear-site-data': '"cache"',
    }),
    { 'content-type': 'text/plain' },
  )
})

test('a service answering with a status Node cannot send is refused as 502', async (t) => {
  const upstream = createServer((_request, response) => {
    response.socket?.write('HTTP/1.1 099 Odd\r\nContent-Length: 2\r\n\r\nok')
    response.socket?.destroy()
  })
  const front = createServer((request, response) => {
    void proxyRequest(
      request,
      response,
      {
        path: '/',
        open: async () => connect((upstream.address() as AddressInfo).port, '127.0.0.1'),
        requestHeaders: () => ({ host: 'x' }),
        responseHeaders: (headers) => returnedHeaders(headers),
      },
      'gone',
    )
  })
  await Promise.all([
    new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve)),
    new Promise<void>((resolve) => front.listen(0, '127.0.0.1', resolve)),
  ])
  t.after(() => {
    upstream.close()
    front.close()
  })
  const response = await fetch(`http://127.0.0.1:${(front.address() as AddressInfo).port}/`)
  assert.equal(response.status, 502)
  assert.equal(await response.text(), 'gone')
})

test('proxyUpgrade expands array headers and skips undefined headers', async (t) => {
  const upstream = createServer()
  upstream.on('upgrade', (_request, socket) => {
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'X-Multi: first\r\n' +
        'X-Multi: second\r\n' +
        '\r\n',
    )
    socket.end()
  })
  const front = createServer()
  front.on('upgrade', (_request, socket, head) => {
    void proxyUpgrade(socket, head, {
      path: '/',
      open: async () => connect((upstream.address() as AddressInfo).port, '127.0.0.1'),
      requestHeaders: () => ({ host: 'x' }),
      responseHeaders: (headers) => ({
        ...returnedHeaders(headers),
        'x-array': ['a', 'b'],
        'x-omitted': undefined,
      }),
    })
  })
  await Promise.all([
    new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve)),
    new Promise<void>((resolve) => front.listen(0, '127.0.0.1', resolve)),
  ])
  t.after(() => {
    upstream.close()
    front.close()
  })
  const raw = await new Promise<string>((resolve, reject) => {
    const client = connect((front.address() as AddressInfo).port, '127.0.0.1', () => {
      client.write(
        'GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
      )
    })
    const chunks: Buffer[] = []
    client.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    client.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    client.on('error', reject)
  })
  assert.match(raw, /^HTTP\/1\.1 101 Switching Protocols\r\n/u)
  assert.match(raw, /x-array: a\r\nx-array: b\r\n/u)
  assert.doesNotMatch(raw, /x-omitted/u)
  assert.doesNotMatch(raw, /undefined/u)
})
