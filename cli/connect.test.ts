import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createServer as createHttpServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { json } from 'node:stream/consumers'
import { WebSocketServer } from 'ws'
import { CONNECT_PATH } from '../shared/connect.ts'
import { buildInfo } from '../server/build-info.ts'
import { pairCanvas } from './connect.ts'
import { saveConfig } from './config.ts'
import { cliArgs, cliLoader } from './test-cli.ts'

const token = 'A'.repeat(43)
const code = 'B'.repeat(43)
const connectionId = 'cnx_abcdefghijkl'

/** A Canvas HTTP endpoint that answers the one pairing claim, recording how it was asked. */
async function pairServer(
  t: import('node:test').TestContext,
  answer: (claim: { connectionId?: string }) => { status: number; body: unknown },
) {
  const requests: Array<{ method?: string; path: string; authorization?: string }> = []
  const server = createHttpServer(async (request, response) => {
    const { status, body } = answer((await json(request)) as { connectionId?: string })
    requests.push({
      method: request.method,
      path: request.url ?? '',
      ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}),
    })
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const { port } = server.address() as { port: number }
  return { url: `http://127.0.0.1:${port}`, requests }
}

/** A private XDG configuration home for the CLI this process calls in it. */
async function configHome(t: import('node:test').TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-connect-'))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = join(root, 'config')
  t.after(async () => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
    await rm(root, { recursive: true, force: true })
  })
  return { root, configFile: join(root, 'config', 'canvas', 'connect.json') }
}

test('pair URLs carry only a pairing code in the fragment', async (t) => {
  const home = await configHome(t)
  for (const url of [
    'not a URL',
    `https://canvas.example/?token=${token}`,
    'https://canvas.example/#pair=short',
    `https://user@canvas.example/#pair=${code}`,
    `https://canvas.example/?other=value#pair=${code}`,
  ])
    await assert.rejects(pairCanvas(url), /Use the (complete )?Canvas connection URL/u)
  assert.equal(
    await readFile(home.configFile, 'utf8').catch(() => undefined),
    undefined,
    'an invalid pairing URL saves nothing',
  )
})

test('pairing validates the Canvas response and saves the credential privately', async (t) => {
  const home = await configHome(t)
  const server = await pairServer(t, () => ({
    status: 200,
    body: { connectionId, name: 'Laptop', token },
  }))
  const paired = await pairCanvas(`${server.url}/workspace/#pair=${code}`)
  assert.deepEqual(server.requests, [
    {
      method: 'POST',
      path: '/workspace/api/connect/pair',
      authorization: `Bearer ${code}`,
    },
  ])
  assert.deepEqual(paired, {
    endpoint: { url: `${server.url}/workspace` },
    token,
    connectionId,
    name: 'Laptop',
  })
  assert.deepEqual(JSON.parse(await readFile(home.configFile, 'utf8')), paired)
  // The token is a credential: only this account reads it, or writes beside it.
  assert.equal((await stat(home.configFile)).mode & 0o777, 0o600)
  assert.equal((await stat(join(home.root, 'config', 'canvas'))).mode & 0o777, 0o700)

  const invalid = await pairServer(t, () => ({
    status: 200,
    body: { connectionId, name: 'Laptop' },
  }))
  await assert.rejects(pairCanvas(`${invalid.url}#pair=${code}`), /invalid pairing response/u)
  const rejected = await pairServer(t, () => ({ status: 401, body: {} }))
  await assert.rejects(pairCanvas(`${rejected.url}#pair=${code}`), /invalid or expired/u)
})

test('one machine stays paired with one Canvas instance unless moved on purpose', async (t) => {
  const home = await configHome(t)
  const first = await pairServer(t, () => ({
    status: 200,
    body: { connectionId, name: 'Laptop', token },
  }))
  const desktop = { connectionId: 'cnx_other12345678', name: 'Desktop', token }
  const second = await pairServer(t, (claim) =>
    claim.connectionId && claim.connectionId !== desktop.connectionId
      ? { status: 409, body: {} }
      : { status: 200, body: desktop },
  )
  await pairCanvas(`${first.url}#pair=${code}`)
  await assert.rejects(
    pairCanvas(`${second.url}#pair=${code}`),
    /already connected to Laptop; pass --replace/u,
  )
  assert.equal(JSON.parse(await readFile(home.configFile, 'utf8')).name, 'Laptop')
  // --replace moves the machine; the configuration names the new instance.
  const moved = await pairCanvas(`${second.url}#pair=${code}`, { replace: true })
  assert.equal(moved.name, 'Desktop')
  assert.deepEqual(JSON.parse(await readFile(home.configFile, 'utf8')), moved)
  // Pairing the same instance again needs no --replace.
  assert.equal((await pairCanvas(`${second.url}#pair=${code}`)).connectionId, moved.connectionId)
})

test('a source CLI has no build hash, and a built one hashes its own entry', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-own-build-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const report = () =>
    `import { ownBuild } from ${JSON.stringify(new URL('./connect.ts', import.meta.url).href)}\nconsole.log(JSON.stringify(await ownBuild()))\n`
  const run = async (extension: '.mjs' | '.mts') => {
    const shim = join(root, `own-build${extension}`)
    await writeFile(shim, report())
    const child = spawn(process.execPath, ['--import', cliLoader, shim], {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: root },
    })
    let stdout = '',
      stderr = ''
    child.stdout.on('data', (data) => (stdout += data))
    child.stderr.on('data', (data) => (stderr += data))
    const code = await new Promise<number | null>((resolve) => child.once('close', resolve))
    assert.equal(code, 0, stderr)
    return { shim, build: JSON.parse(stdout) as { version: string; hash: string } }
  }
  const built = await run('.mjs')
  assert.equal(built.build.version, buildInfo.version)
  assert.equal(
    built.build.hash,
    createHash('sha256')
      .update(await readFile(built.shim))
      .digest('hex'),
    'a deployed .mjs CLI names itself by its content',
  )
  // A source entry is TypeScript, which no build hash names: the server's build is the machine's.
  const source = await run('.mts')
  assert.equal(source.build.version, buildInfo.version)
  assert.equal(source.build.hash, '')
})

/** A Canvas machine endpoint the CLI dials: it answers auth and hello, then one command or a build. */
async function machineServer(
  t: import('node:test').TestContext,
  options: { mode: 'ready' } | { mode: 'upgrade'; bytes: Buffer; hash: string },
) {
  const server = createHttpServer((_request, response) => response.writeHead(404).end())
  const sockets = new WebSocketServer({ server, path: CONNECT_PATH, maxPayload: 16 * 1024 * 1024 })
  const hellos: Array<Record<string, unknown>> = []
  const headers: Array<Record<string, unknown>> = []
  let answered!: (value: unknown) => void
  const result = new Promise<unknown>((resolve) => (answered = resolve))
  sockets.on('connection', (socket) => {
    let stage = 'auth'
    socket.on('message', (data: Buffer, binary: boolean) => {
      assert(!binary || stage !== 'auth')
      const frame = JSON.parse(data.toString()) as Record<string, unknown>
      if (stage === 'auth') {
        assert.equal(frame.type, 'auth')
        assert.equal(frame.token, token)
        stage = 'hello'
        return
      }
      if (frame.type === 'hello') {
        hellos.push(frame)
        assert.equal(frame.build !== undefined, true)
        if (options.mode === 'upgrade') {
          socket.send(
            JSON.stringify({
              type: 'upgrade',
              server: { version: buildInfo.version, hash: options.hash },
            }),
          )
          socket.send(JSON.stringify({ type: 'open', id: 'bundle-1', stream: { kind: 'bundle' } }))
          return
        }
        stage = 'command'
        socket.send(
          JSON.stringify({
            type: 'ready',
            server: { version: buildInfo.version, hash: '' },
            connection: { id: connectionId, name: 'Fixture' },
          }),
        )
        return
      }
      if (frame.type === 'stream') {
        assert.equal(frame.id, 'bundle-1')
        socket.send(options.mode === 'upgrade' ? options.bytes : Buffer.alloc(0))
        socket.close(1000, 'Bundle sent')
        return
      }
      if (frame.type === 'result') {
        answered(frame.value)
        return
      }
      // A command's one header line, and the reply it waits for.
      headers.push(frame)
      if (frame.kind === 'url' || frame.kind === 'directory')
        socket.send(JSON.stringify({ ok: true }) + '\n')
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as { port: number }
  t.after(async () => {
    for (const socket of sockets.clients) socket.terminate()
    await new Promise<void>((resolve) => sockets.close(() => resolve()))
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  return { url: `http://127.0.0.1:${port}`, hellos, headers, result, sockets }
}

/** Runs the CLI on this machine against an endpoint it is configured for. */
function runCli(
  home: string,
  configDirectory: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, cliArgs(args), {
      cwd: home,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        LANG: 'C.UTF-8',
        XDG_CONFIG_HOME: configDirectory,
        HERDR_SOCKET_PATH: join(home, 'herdr.sock'),
        HERDR_PANE_ID: 'w1:p1',
        ...env,
      },
    })
    let stdout = '',
      stderr = ''
    child.stdout.on('data', (data) => (stdout += data))
    child.stderr.on('data', (data) => (stderr += data))
    child.once('error', reject)
    child.once('close', (code) => resolve({ code, stdout, stderr }))
  })
}

async function pairMachine(t: import('node:test').TestContext, url: string) {
  const home = await mkdtemp(join(tmpdir(), 'canvas-connect-run-'))
  const configDirectory = join(home, 'config')
  await mkdir(configDirectory, { recursive: true })
  await saveConfig(
    { endpoint: { url }, token, connectionId, name: 'Fixture' },
    join(configDirectory, 'canvas', 'connect.json'),
  )
  t.after(() => rm(home, { recursive: true, force: true }))
  return { home, configDirectory }
}

test('a matching build runs the command over the machine connection', async (t) => {
  const server = await machineServer(t, { mode: 'ready' })
  const machine = await pairMachine(t, server.url)
  const result = await runCli(machine.home, machine.configDirectory, [
    'open',
    'https://example.test/page',
  ])
  assert.deepEqual([result.code, result.stdout, result.stderr], [0, '', ''])
  assert.deepEqual(server.headers, [
    {
      version: 1,
      runtime: 'herdr',
      nativeSocket: join(machine.home, 'herdr.sock'),
      paneId: 'w1:p1',
      kind: 'url',
      url: 'https://example.test/page',
    },
  ])
})

test('another build is fetched, installed under its hash and re-executed with the same arguments', async (t) => {
  const bytes = Buffer.from('console.log(JSON.stringify(process.argv.slice(2)))\nprocess.exit(7)\n')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const server = await machineServer(t, { mode: 'upgrade', bytes, hash })
  const machine = await pairMachine(t, server.url)
  const result = await runCli(machine.home, machine.configDirectory, [
    'open',
    'https://example.test/page',
  ])
  assert.equal(result.code, 7, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), ['open', 'https://example.test/page'])
  const installed = join(machine.home, '.local/share/canvas/cli', hash, 'canvas.mjs')
  assert.deepEqual(await readFile(installed), bytes)
})

test('a damaged build is refused before anything runs', async (t) => {
  const bytes = Buffer.from('console.log("must never run")\nprocess.exit(7)\n')
  const server = await machineServer(t, { mode: 'upgrade', bytes, hash: 'a'.repeat(64) })
  const machine = await pairMachine(t, server.url)
  const result = await runCli(machine.home, machine.configDirectory, [
    'open',
    'https://example.test/page',
  ])
  assert.equal(result.code, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /damaged CLI/u)
})

test('a foreground connection answers the machine operations the server asks for', async (t) => {
  const server = await machineServer(t, { mode: 'ready' })
  const machine = await pairMachine(t, server.url)
  const file = join(machine.home, 'present.txt')
  await writeFile(file, 'present')
  const child = spawn(process.execPath, cliArgs(['connect']), {
    cwd: machine.home,
    env: {
      PATH: process.env.PATH,
      HOME: machine.home,
      LANG: 'C.UTF-8',
      XDG_CONFIG_HOME: machine.configDirectory,
    },
  })
  let stderr = ''
  child.stderr.on('data', (data) => (stderr += data))
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  })
  const deadline = Date.now() + 10_000
  while (!stderr.includes('canvas: connected to Fixture')) {
    if (Date.now() > deadline) assert.fail(`foreground never connected: ${stderr}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  // The foreground is registered; the server asks this machine which candidates are files.
  const [socket] = [...server.sockets.clients]
  assert(socket)
  socket.send(
    JSON.stringify({
      type: 'run',
      id: 'run-1',
      request: {
        operation: 'check-files',
        candidates: [[file, join(machine.home, 'missing.txt')], [join(machine.home, 'gone')]],
      },
    }),
  )
  assert.deepEqual(await server.result, [[0, 0]])
  assert.equal(server.hellos.length, 1)
  assert.equal(server.hellos[0]!.role, 'foreground')
  child.kill('SIGTERM')
  await new Promise<void>((resolve) => child.once('close', () => resolve()))
})

test('the connect command refuses an incomplete pairing URL without a stack trace', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'canvas-connect-pair-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const result = await runCli(home, join(home, 'config'), [
    'connect',
    'pair',
    'https://canvas.example/#pair=short',
  ])
  assert.equal(result.code, 2)
  assert.equal(result.stderr, 'canvas connect: error: Use the complete Canvas connection URL\n')
})
