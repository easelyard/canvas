import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { duplexPair } from 'node:stream'
import { test } from 'node:test'
import { readConnectionFile } from './connection-files.ts'
import { setMachines, type Machines } from './machine.ts'
import type { Connection } from './model.ts'

const connection = { id: 'cvr_1', name: 'Local' } as Connection

test('readConnectionFile aborts a stalled header read by destroying the stream and cleans up', async () => {
  const [server, host] = duplexPair()
  setMachines({
    stream: async () => server,
  } as unknown as Machines)
  const controller = new AbortController()
  const reading = readConnectionFile(connection, '/tmp/file.bin', controller.signal)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1)
  controller.abort(new Error('cancelled'))
  await assert.rejects(reading, /cancelled/)
  assert.equal(server.destroyed, true)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  host.destroy()
})

test('readConnectionFile aborts a stalled body read and removes its abort listener', async () => {
  const [server, host] = duplexPair()
  setMachines({
    stream: async () => server,
  } as unknown as Machines)
  const controller = new AbortController()
  host.write(JSON.stringify({ filename: 'data.bin', size: 100 }) + '\n')
  host.write(Buffer.from('part'))
  const file = await readConnectionFile(connection, '/tmp/data.bin', controller.signal)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1)
  const iterator = file.chunks[Symbol.asyncIterator]()
  const first = await iterator.next()
  assert.equal(first.done, false)
  const pending = iterator.next()
  controller.abort(new Error('stopped'))
  await assert.rejects(pending, /stopped/)
  assert.equal(server.destroyed, true)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  host.destroy()
})

test('readConnectionFile removes its abort listener on normal completion', async () => {
  const [server, host] = duplexPair()
  setMachines({
    stream: async () => server,
  } as unknown as Machines)
  const controller = new AbortController()
  host.write(JSON.stringify({ filename: 'ok.txt', size: 2 }) + '\n')
  host.end('hi')
  const file = await readConnectionFile(connection, '/tmp/ok.txt', controller.signal)
  const chunks: Buffer[] = []
  for await (const chunk of file.chunks) chunks.push(Buffer.from(chunk))
  assert.equal(Buffer.concat(chunks).toString('utf8'), 'hi')
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})
