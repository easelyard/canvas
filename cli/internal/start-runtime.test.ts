import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { herdrSocketPaths } from '../../server/herdr/api.ts'
import { startLocalRuntime } from './start-runtime.ts'

async function tempDir(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'cv-start-rt-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function writeExecutable(path: string, content: string) {
  await writeFile(path, content, 'utf8')
  await chmod(path, 0o755)
}

async function listen(t: TestContext, path: string) {
  const server = createServer((socket) => socket.destroy())
  await once(server.listen(path), 'listening')
  const close = () =>
    server.listening ? new Promise<void>((resolve) => server.close(() => resolve())) : undefined
  t.after(close)
  return close
}

function killLater(t: TestContext, pidFile: string) {
  t.after(async () => {
    const raw = await readFile(pidFile, 'utf8').catch(() => '')
    const pid = Number(raw.trim())
    if (Number.isInteger(pid) && pid > 1) {
      try {
        process.kill(pid, 'SIGTERM')
      } catch {}
    }
  })
}

test('start-runtime validates configuration and rejects raw Windows pipes for herdr', async (t) => {
  const root = await tempDir(t)
  const env = { HOME: root, PATH: '', XDG_CONFIG_HOME: join(root, 'config') }
  await assert.rejects(
    startLocalRuntime({ operation: 'start-runtime', runtime: 'hc', session: '../bad' }, { env }),
    /Invalid core session name/u,
  )
  await assert.rejects(
    startLocalRuntime(
      { operation: 'start-runtime', runtime: 'hc', socket: 'relative.sock' },
      { env },
    ),
    /Core socket must be an absolute socket path/u,
  )
  await assert.rejects(
    startLocalRuntime({ operation: 'start-runtime', runtime: 'herdr', session: '..' }, { env }),
    /Invalid herdr session name/u,
  )
  await assert.rejects(
    startLocalRuntime(
      {
        operation: 'start-runtime',
        runtime: 'herdr',
        socket: String.raw`\\.\pipe\herdr-test`,
      },
      { env, platform: 'win32' },
    ),
    /raw Windows named pipe/u,
  )
  await assert.rejects(
    startLocalRuntime(
      { operation: 'start-runtime', runtime: 'hc' },
      { env, searchStandardDirs: false },
    ),
    /herdr-core \(hc\) is not installed/u,
  )
  await assert.rejects(
    startLocalRuntime(
      { operation: 'start-runtime', runtime: 'herdr' },
      { env, searchStandardDirs: false },
    ),
    /herdr is not installed/u,
  )
})

test('start-runtime starts herdr-core via hc server start, stays idempotent, and ignores unrelated hc binaries', async (t) => {
  const root = await tempDir(t)
  const fakeBin = join(root, 'fake-bin')
  const realBin = join(root, 'real-bin')
  const runDir = join(root, 'run')
  const recordFile = join(root, 'hc-record.json')
  const pidFile = join(root, 'hc.pid')
  await mkdir(fakeBin, { recursive: true })
  await mkdir(realBin, { recursive: true })
  await mkdir(join(runDir, 'herdr-core'), { recursive: true })
  killLater(t, pidFile)

  // Unrelated `hc` binary earlier in PATH must be skipped via `--version` check.
  await writeExecutable(join(fakeBin, 'hc'), '#!/bin/sh\necho "herbstclient 0.9.5"\n')

  // Stub `hc` that answers `--version` and spawns a detached socket listener on `server start`.
  const listenerScript = join(root, 'listen.mjs')
  await writeFile(
    listenerScript,
    `import { createServer } from 'node:net'
import { writeFileSync, unlinkSync } from 'node:fs'
const target = process.argv[2]
try { unlinkSync(target) } catch {}
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
const server = createServer((s) => s.destroy())
server.listen(target)
setTimeout(() => server.close(), 30_000)
`,
  )
  await writeExecutable(
    join(realBin, 'hc'),
    `#!${process.execPath}
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
if (process.argv[2] === '--version') {
  console.log('hc 0.1.0-test')
  process.exit(0)
}
if (process.argv[2] === 'server' && process.argv[3] === 'start') {
  const socket = process.env.HC_SOCKET || join(process.env.XDG_RUNTIME_DIR, 'herdr-core', (process.env.HC_SESSION || 'default') + '.sock')
  writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({ argv: process.argv.slice(2), session: process.env.HC_SESSION, socket }))
  const child = spawn(${JSON.stringify(process.execPath)}, [${JSON.stringify(listenerScript)}, socket], { detached: true, stdio: 'ignore' })
  child.unref()
  process.exit(0)
}
console.error('unexpected invocation')
process.exit(1)
`,
  )

  const env = {
    HOME: root,
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_RUNTIME_DIR: runDir,
    PATH: `${fakeBin}:${realBin}`,
  }
  const started = await startLocalRuntime(
    { operation: 'start-runtime', runtime: 'hc', session: 'work' },
    { env, searchStandardDirs: false, pollIntervalMs: 20, timeoutMs: 5_000 },
  )
  assert.deepEqual(started, { started: true })
  const recorded = JSON.parse(await readFile(recordFile, 'utf8'))
  assert.deepEqual(recorded.argv, ['server', 'start'])
  assert.equal(recorded.session, 'work')
  assert.equal(recorded.socket, join(runDir, 'herdr-core', 'work.sock'))

  // Already running: idempotent, does not re-run hc.
  await rm(recordFile)
  const second = await startLocalRuntime(
    { operation: 'start-runtime', runtime: 'hc', session: 'work' },
    { env, searchStandardDirs: false, pollIntervalMs: 20, timeoutMs: 5_000 },
  )
  assert.deepEqual(second, { started: false })
  await assert.rejects(readFile(recordFile, 'utf8'))
})

test('start-runtime surfaces crisp errors when herdr-core fails to start', async (t) => {
  const root = await tempDir(t)
  const bin = join(root, 'bin')
  await mkdir(bin, { recursive: true })
  await writeExecutable(
    join(bin, 'hc'),
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "hc 0.1.0"; exit 0; fi
echo "cannot bind socket: permission denied" >&2
exit 1
`,
  )
  const env = {
    HOME: root,
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_RUNTIME_DIR: join(root, 'run'),
    PATH: bin,
  }
  await assert.rejects(
    startLocalRuntime(
      { operation: 'start-runtime', runtime: 'hc' },
      { env, searchStandardDirs: false, timeoutMs: 3_000 },
    ),
    /cannot bind socket: permission denied/u,
  )
})

test('start-runtime starts detached herdr server for named sessions and custom sockets', async (t) => {
  const root = await tempDir(t)
  const bin = join(root, 'bin')
  const config = join(root, 'config')
  const recordFile = join(root, 'herdr-record.json')
  const pidFile = join(root, 'herdr.pid')
  await mkdir(bin, { recursive: true })
  killLater(t, pidFile)

  await writeExecutable(
    join(bin, 'herdr'),
    `#!${process.execPath}
import { createServer } from 'node:net'
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs'
import { dirname, join, parse } from 'node:path'
const args = process.argv.slice(2)
if (args[0] !== 'server') process.exit(2)
const sessionIndex = args.indexOf('--session')
const session = sessionIndex >= 0 ? args[sessionIndex + 1] : undefined
const api = process.env.HERDR_SOCKET_PATH || join(process.env.XDG_CONFIG_HOME, 'herdr', ...(session ? ['sessions', session] : []), 'herdr.sock')
const parsed = parse(api)
const client = join(parsed.dir, parsed.name + '-client.sock')
mkdirSync(dirname(api), { recursive: true })
for (const p of [api, client]) { try { unlinkSync(p) } catch {} }
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({
  args,
  herdrEnv: process.env.HERDR_ENV ?? null,
  herdrSocket: process.env.HERDR_SOCKET_PATH ?? null,
  herdrSession: process.env.HERDR_SESSION ?? null,
  startupCwd: process.env.HERDR_STARTUP_CWD ?? null,
}))
const s1 = createServer((s) => s.destroy()).listen(api)
const s2 = createServer((s) => s.destroy()).listen(client)
setTimeout(() => { s1.close(); s2.close() }, 30_000)
`,
  )

  const env = {
    HOME: root,
    XDG_CONFIG_HOME: config,
    PATH: bin,
    // Polluted parent env must not hijack a named session.
    HERDR_ENV: 'nested',
    HERDR_SOCKET_PATH: join(root, 'wrong.sock'),
    HERDR_SESSION: 'wrong',
  }
  const started = await startLocalRuntime(
    { operation: 'start-runtime', runtime: 'herdr', session: 'dev' },
    { env, searchStandardDirs: false, pollIntervalMs: 20, timeoutMs: 5_000 },
  )
  assert.deepEqual(started, { started: true })
  const recorded = JSON.parse(await readFile(recordFile, 'utf8'))
  assert.deepEqual(recorded.args, ['server', '--session', 'dev'])
  assert.equal(recorded.herdrEnv, null)
  assert.equal(recorded.herdrSocket, null)
  assert.equal(recorded.herdrSession, null)
  assert.equal(recorded.startupCwd, root)

  // Idempotent when both sockets are already listening.
  assert.deepEqual(
    await startLocalRuntime(
      { operation: 'start-runtime', runtime: 'herdr', session: 'dev' },
      { env, searchStandardDirs: false, pollIntervalMs: 20, timeoutMs: 5_000 },
    ),
    { started: false },
  )

  // Custom socket path uses HERDR_SOCKET_PATH without --session.
  const custom = join(root, 'custom', 'team.sock')
  await rm(recordFile)
  // Capture the first stub PID before the second run overwrites pidFile so cleanup kills both.
  const prevPid = Number((await readFile(pidFile, 'utf8')).trim())
  t.after(() => {
    try {
      process.kill(prevPid, 'SIGTERM')
    } catch {}
  })
  const customResult = await startLocalRuntime(
    { operation: 'start-runtime', runtime: 'herdr', socket: custom, session: 'ignored' },
    { env, searchStandardDirs: false, pollIntervalMs: 20, timeoutMs: 5_000 },
  )
  assert.deepEqual(customResult, { started: true })
  const customRecorded = JSON.parse(await readFile(recordFile, 'utf8'))
  assert.deepEqual(customRecorded.args, ['server'])
  assert.equal(customRecorded.herdrSocket, custom)
  const expectedPaths = herdrSocketPaths({ herdrSocket: custom }, env)
  assert.equal(expectedPaths.api, custom)
})

test('start-runtime fails fast when herdr exits before listening and recovers from a stale socket', async (t) => {
  const root = await tempDir(t)
  const bin = join(root, 'bin')
  const socketDir = join(root, 'stale')
  await mkdir(bin, { recursive: true })
  await mkdir(socketDir, { recursive: true })

  // Create and immediately close a socket file to leave a stale socket on disk.
  const apiPath = join(socketDir, 'herdr.sock')
  const close = await listen(t, apiPath)
  await close()

  await writeExecutable(join(bin, 'herdr'), '#!/bin/sh\nexit 17\n')
  const env = { HOME: root, XDG_CONFIG_HOME: join(root, 'config'), PATH: bin }
  await assert.rejects(
    startLocalRuntime(
      { operation: 'start-runtime', runtime: 'herdr', socket: apiPath },
      { env, searchStandardDirs: false, pollIntervalMs: 20, timeoutMs: 5_000 },
    ),
    /herdr exited with code 17/u,
  )
})
