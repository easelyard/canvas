import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { cliArgs } from './test-cli.ts'

/** A registry with one live bridge whose record names `payload`. */
async function fixture(t: import('node:test').TestContext, payload: string) {
  const root = mkdtempSync(join(tmpdir(), 'canvas-hand-off-'))
  const registry = join(root, 'bridges'),
    nativeSocket = join(root, 'native.sock'),
    socket = join(root, 'bridge.sock')
  mkdirSync(registry, { mode: 0o700 })
  const server: Server = createServer((client) => client.destroy())
  await new Promise<void>((resolve) => server.listen(socket, resolve))
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })
  writeFileSync(
    join(registry, 'bridge.json'),
    JSON.stringify({
      version: 2,
      nativeSocket,
      socket,
      secret: randomBytes(24).toString('base64url'),
      node: process.execPath,
      payload,
    }),
    { mode: 0o600 },
  )
  const run = (args: string[]) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, cliArgs(args), {
        cwd: root,
        env: {
          PATH: '/usr/bin:/bin',
          HERDR_SOCKET_PATH: nativeSocket,
          HERDR_PANE_ID: 'pane',
          CANVAS_BRIDGE_REGISTRY_DIR: registry,
        },
      })
      let stdout = '',
        stderr = ''
      child.stdout.on('data', (data) => (stdout += data))
      child.stderr.on('data', (data) => (stderr += data))
      child.once('error', reject)
      child.once('close', (code) => resolve({ code, stdout, stderr }))
    })
  return { root, run }
}

test('a command hands off to the CLI its terminal bridge names, with its arguments unchanged', async (t) => {
  const payload = join(tmpdir(), `canvas-hand-off-${process.pid}.mjs`)
  writeFileSync(
    payload,
    'console.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }))\nprocess.exit(7)\n',
  )
  t.after(() => rmSync(payload, { force: true }))
  const f = await fixture(t, payload)
  const args = ['open', '--runtime', 'herdr', "quoted ' $(not-run) `x` 中文"]
  const result = await f.run(args)
  assert.equal(result.code, 7, result.stderr)
  const observed = JSON.parse(result.stdout)
  assert.deepEqual(observed.args, args, 'arguments reach the other CLI without a shell')
  assert.equal(observed.cwd, f.root)
})

test('a bridge naming this CLI, or a payload that is gone, is served here without a hand-off', async (t) => {
  for (const payload of [join(tmpdir(), 'canvas-missing-payload.mjs'), cliArgs([])[2]!]) {
    const f = await fixture(t, payload)
    const result = await f.run(['open', 'https://example.test/'])
    // The fixture bridge closes at once: this CLI reached it itself.
    assert.equal(result.code, 1)
    assert.match(result.stderr, /open connection closed/u)
  }
})

test('version and help never consult the terminal bridge', async (t) => {
  const payload = join(tmpdir(), `canvas-hand-off-never-${process.pid}.mjs`)
  writeFileSync(payload, 'process.exit(9)\n')
  t.after(() => rmSync(payload, { force: true }))
  const f = await fixture(t, payload)
  assert.equal((await f.run(['version'])).code, 0)
  assert.equal((await f.run(['--help'])).code, 0)
})
