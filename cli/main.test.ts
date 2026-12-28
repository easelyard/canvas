import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { existsSync, mkdirSync, mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { cliArgs } from './test-cli.ts'

function spawnCanvas(args: string[], directory: string, env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, cliArgs(args), {
    cwd: directory,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: directory,
      CANVAS_DATA_DIR: join(directory, 'data'),
      ...env,
    },
    encoding: 'utf8',
    timeout: 10000,
  })
}
function run(args: string[]) {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'canvas-cli-'))
  return spawnCanvas(args, directory.path)
}

test('help and version need neither an account nor a connection', () => {
  assert.equal(run(['--help']).status, 0)
  const version = run(['version'])
  assert.deepEqual([version.status, version.stdout.trim()], [0, 'development'])
})

test('unsupported commands and absent open arguments fail without starting the server', () => {
  for (const args of [['setup'], ['unknown'], ['open'], ['serve', '--unknown']]) {
    const result = run(args)
    assert.equal(result.status, 2)
    assert.match(result.stderr, /^error: /u)
  }
})

test('open and capture outside a connected terminal say so', () => {
  for (const args of [
    ['open', '.'],
    ['capture', '/usr/bin/true'],
  ]) {
    const result = run(args)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /No terminal found/u)
  }
})

test('serve refuses an unsupported database and bad settings without a stack or new files', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'canvas-cli-'))
  const data = join(directory.path, 'data')
  mkdirSync(data)
  const database = join(data, 'canvas.db')
  {
    using db = new DatabaseSync(database)
    db.exec('CREATE TABLE existing (id INTEGER)')
  }
  const unsupported = spawnCanvas(['serve'], directory.path, { CANVAS_DATA_DIR: data })
  assert.equal(unsupported.status, 1)
  assert.equal(
    unsupported.stderr,
    `canvas: ${database} was made by Canvas 0.x, which 1.0 cannot open. Nothing was changed. 0.x data needs a separate conversion; to try 1.0, set CANVAS_DATA_DIR to a new directory.\n`,
  )
  assert.equal(unsupported.stdout, '')
  assert.equal(existsSync(join(data, 'auth.json')), false)

  const fresh = join(directory.path, 'fresh')
  const badTransport = spawnCanvas(['serve'], directory.path, {
    CANVAS_DATA_DIR: fresh,
    CANVAS_ALLOWED_TRANSPORTS: 'local,bogus',
  })
  assert.equal(badTransport.status, 1)
  assert.equal(
    badTransport.stderr,
    'canvas: Invalid CANVAS_ALLOWED_TRANSPORTS. Use local, ssh or connect.\n',
  )
  assert.equal(existsSync(fresh), false, 'a refused start writes nothing')
})

test('serve reports a bad or busy port without a stack trace', async () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'canvas-cli-'))
  const bad = spawnCanvas(['serve'], directory.path, { CANVAS_PORT: 'abc' })
  assert.equal(bad.status, 1)
  assert.equal(bad.stderr, 'canvas: CANVAS_PORT must be a port from 1 to 65535\n')
  const busy = createServer().listen(0, '127.0.0.1')
  await once(busy, 'listening')
  const { port } = busy.address() as AddressInfo
  const result = spawnCanvas(['serve'], directory.path, { CANVAS_PORT: String(port) })
  await new Promise((resolve) => busy.close(resolve))
  assert.equal(result.status, 1)
  assert.equal(
    result.stderr,
    `canvas: Canvas cannot listen on 127.0.0.1:${port}: the address is already in use\n`,
  )
})

test('a command whose output pipe closes early exits cleanly', async () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'canvas-cli-'))
  const child = spawn(process.execPath, cliArgs(['skills', 'get', 'core']), {
    cwd: directory.path,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: directory.path,
      CANVAS_DATA_DIR: join(directory.path, 'data'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.destroy()
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => (stderr += chunk))
  const code = await new Promise<number | null>((resolve) => child.once('close', resolve))
  assert.equal(code, 0)
  assert.equal(stderr, '')
})
