// A command runs where it was typed: against the machine's one saved connection, in this process.
import test from 'node:test'
import assert from 'node:assert/strict'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import { machineEndpoint } from './test-cli.ts'

/** The next line an endpoint's command socket reads, as a JSON object. */
function header(stream: Duplex): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let data = ''
    stream.on('error', reject)
    stream.on('data', (chunk: Buffer) => {
      data += chunk.toString()
      const end = data.indexOf('\n')
      if (end < 0) return
      resolve(JSON.parse(data.slice(0, end)) as Record<string, unknown>)
    })
  })
}

test('a command runs here, on the saved connection, with its arguments unchanged', async (t) => {
  const machine = await machineEndpoint(t)
  const pending = machine.next()
  const address = 'https://example.test/page?q=中文&name=a%20b'
  const run = machine.run(['open', '--', address], { pane: 'w1:p1' })
  const stream = await pending
  assert.deepEqual(await header(stream), {
    version: 1,
    runtime: 'herdr',
    nativeSocket: machine.nativeSocket,
    paneId: 'w1:p1',
    kind: 'url',
    url: address,
  })
  stream.end(JSON.stringify({ ok: true }) + '\n')
  assert.deepEqual(await run, { code: 0, stdout: '', stderr: '' })
  assert.equal(machine.accepted(), 1, 'the command used this machine’s one connection')
})

test('each command opens its own connection and carries only its own request', async (t) => {
  const machine = await machineEndpoint(t)
  await writeFile(join(machine.work, 'draft.md'), '# draft')
  const first = machine.next()
  const running = machine.run(['open', 'draft.md'], { pane: 'w1:p1' })
  const one = await first
  assert.equal((await header(one)).kind, 'file')
  one.end(JSON.stringify({ ok: false, reason: 'not-attached' }) + '\n')
  assert.equal((await running).code, 1)

  const second = machine.next()
  const again = machine.run(['open', '--', 'https://example.test/'], { pane: 'w1:p1' })
  const two = await second
  assert.equal((await header(two)).url, 'https://example.test/')
  two.end(JSON.stringify({ ok: true }) + '\n')
  assert.equal((await again).code, 0)
  assert.equal(machine.accepted(), 2, 'no connection is shared between commands')
})

test('version and help never consult the connection', async (t) => {
  const machine = await machineEndpoint(t)
  assert.equal((await machine.run(['version'])).code, 0)
  assert.equal((await machine.run(['--help'])).code, 0)
  assert.equal(machine.accepted(), 0)
})

test('without a saved connection, a command says how to pair this machine', async (t) => {
  const machine = await machineEndpoint(t)
  await rm(machine.configFile)
  const result = await machine.run(['open', '--', 'https://example.test/'], { pane: 'w1:p1' })
  assert.equal(result.code, 1)
  assert.equal(
    result.stderr,
    'canvas: This machine is not connected to Canvas; run `canvas connect pair <url>`\n',
  )
  assert.equal(machine.accepted(), 0)
})
