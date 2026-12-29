import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { serveStatic } from './static-server.ts'

test('serveStatic serves files and survives aborted client downloads cleanly', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-static-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const body = Buffer.alloc(512 * 1024, 0x78)
  await writeFile(join(root, 'large.bin'), body)
  const server = await serveStatic(root, 0)
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const { port } = server.address() as { port: number }

  // Abort a download mid-stream.
  await new Promise<void>((resolve) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: '/large.bin' }, (res) => {
      res.once('data', () => {
        req.destroy()
        resolve()
      })
    })
    req.on('error', () => {})
    req.end()
  })

  // Server remains healthy and serves subsequent requests.
  const response = await fetch(`http://127.0.0.1:${port}/large.bin`)
  assert.equal(response.status, 200)
  assert.equal((await response.arrayBuffer()).byteLength, body.length)
})

test('serveStatic handles missing files and unsupported methods without crashing', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-static-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const server = await serveStatic(root, 0)
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const { port } = server.address() as { port: number }

  const missing = await fetch(`http://127.0.0.1:${port}/nope.txt`)
  assert.equal(missing.status, 404)
  const post = await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' })
  assert.equal(post.status, 501)
  await once(server.close(), 'close')
})
