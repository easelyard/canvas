import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { json } from 'node:stream/consumers'
import { build } from 'esbuild'
import { WebSocketServer } from 'ws'
import { CONNECT_PATH } from '../shared/connect.ts'
import { bundleOptions } from '../server/cli-bundle.ts'
import { ConnectService } from '../server/connect.ts'
import { buildInfo } from '../server/build-info.ts'
import { pairCanvas } from './connect.ts'
import { saveConfig } from './config.ts'
import { cliArgs, runNode } from './test-cli.ts'

const token = 'A'.repeat(43)
const code = 'B'.repeat(43)
const connectionId = 'cnx_abcdefghijkl'

/** A Canvas HTTP endpoint that answers the one pairing claim, recording how it was asked. */
async function pairServer(
  t: TestContext,
  answer: (claim: { connectionId?: string }) => { status: number; body: unknown },
) {
  const requests: Array<{ method?: string; path?: string; authorization?: string }> = []
  const server = createHttpServer(async (request, response) => {
    const { status, body } = answer((await json(request)) as { connectionId?: string })
    const { method, url: path, headers } = request
    requests.push({ method, path, authorization: headers.authorization })
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server[Symbol.asyncDispose]())
  const { port } = server.address() as { port: number }
  return { url: `http://127.0.0.1:${port}`, requests }
}

/** Startup code for a CLI whose deadlines, all of 15 seconds and more, pass in a moment. */
const hurried = `const wait = globalThis.setTimeout
globalThis.setTimeout = (run, ms, ...args) => wait(run, ms >= 15_000 ? 1_500 : ms, ...args)
`

/** A private XDG configuration home for the CLI this process calls in it. */
async function configHome(t: TestContext) {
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

test('two initial configurations cannot both claim a machine', async (t) => {
  const { configFile } = await configHome(t)
  const claim = (id: string) =>
    saveConfig(
      { endpoint: { url: 'http://localhost' }, token, connectionId: id, name: id },
      configFile,
    )
  const results = await Promise.allSettled([claim('first'), claim('second')])
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  const owner = JSON.parse(await readFile(configFile, 'utf8')).connectionId
  await assert.rejects(claim('third'), /already connected/u)
  await claim(owner)
  assert.equal(JSON.parse(await readFile(configFile, 'utf8')).connectionId, owner)
})

test('a source CLI has no build hash, and a built one hashes its own entry', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-own-build-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const socket = fileURLToPath(import.meta.resolve('./internal/socket.ts'))
  const report = `import { ownBuild } from ${JSON.stringify(socket)}\nconsole.log(JSON.stringify(await ownBuild()))\n`
  const run = async (file: string) => {
    const result = await runNode([file], {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: root },
    })
    assert.equal(result.code, 0, result.stderr)
    return JSON.parse(result.stdout) as { version: string; hash: string }
  }
  // A source entry is TypeScript, which no build hash names: the server's build is the machine's.
  const sourceFile = join(root, 'source.mts')
  await writeFile(sourceFile, report)
  const source = await run(sourceFile)
  assert.equal(source.version, buildInfo.version)
  assert.equal(source.hash, '')
  // A deployed CLI is one `.mjs` bundle; an npm bin link named `canvas` still finds that file.
  const entry = join(root, 'entry.ts')
  await writeFile(entry, report)
  const built = join(root, 'canvas.mjs')
  await build({ ...bundleOptions(), entryPoints: [entry], outfile: built, logLevel: 'silent' })
  const link = join(root, 'canvas')
  await symlink(built, link)
  const result = await run(link)
  assert.equal(result.version, buildInfo.version)
  assert.equal(
    result.hash,
    hash('sha256', await readFile(built)),
    'a deployed CLI names itself by its content, even when invoked by a bare bin link',
  )
})

/** A Canvas machine endpoint the CLI dials: it answers auth and hello, then one command or a build. */
async function machineServer(
  t: TestContext,
  options: { mode: 'ready' } | { mode: 'upgrade'; bytes: Buffer; hash: string },
) {
  const server = createHttpServer((_request, response) => response.writeHead(404).end())
  const sockets = new WebSocketServer({ server, path: CONNECT_PATH, maxPayload: 16 * 1024 * 1024 })
  const service = new ConnectService()
  const hellos: Array<Record<string, unknown>> = []
  const headers: Array<Record<string, unknown>> = []
  const { promise: result, resolve: answered } = Promise.withResolvers<unknown>()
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
        assert(frame.build)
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
        if (frame.role === 'foreground') service.register(connectionId, socket)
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
    service.close()
    for (const socket of sockets.clients) socket.terminate()
    await new Promise<void>((resolve) => sockets.close(() => resolve()))
    await server[Symbol.asyncDispose]()
  })
  return { url: `http://127.0.0.1:${port}`, hellos, headers, result, sockets }
}

/** Runs the CLI on this machine against an endpoint it is configured for. */
const runCli = (home: string, configDirectory: string, args: string[], hooks?: string) =>
  runNode(cliArgs(args, hooks), {
    cwd: home,
    env: {
      ...machineEnvironment(home, configDirectory),
      HERDR_SOCKET_PATH: join(home, 'herdr.sock'),
      HERDR_PANE_ID: 'w1:p1',
    },
  })
const machineEnvironment = (home: string, configDirectory: string) => ({
  PATH: process.env.PATH,
  HOME: home,
  LANG: 'C.UTF-8',
  XDG_CONFIG_HOME: configDirectory,
})

async function pairMachine(t: TestContext, url: string) {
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
  const digest = hash('sha256', bytes)
  const server = await machineServer(t, { mode: 'upgrade', bytes, hash: digest })
  const machine = await pairMachine(t, server.url)
  const result = await runCli(machine.home, machine.configDirectory, [
    'open',
    'https://example.test/page',
  ])
  assert.equal(result.code, 7, result.stderr)
  assert.equal(result.stderr, '')
  assert.deepEqual(JSON.parse(result.stdout), ['open', 'https://example.test/page'])
  const installed = join(machine.home, '.local/share/canvas/cli', digest, 'canvas.mjs')
  assert.deepEqual(await readFile(installed), bytes)
})

test('a Canvas that cannot be reached is said to be so, without socket details', async (t) => {
  const closed = createNetServer().listen(0, '127.0.0.1')
  await once(closed, 'listening')
  const { port } = closed.address() as { port: number }
  await closed[Symbol.asyncDispose]()
  const url = `http://127.0.0.1:${port}`
  const machine = await pairMachine(t, url)
  for (const args of [
    ['open', 'https://example.test/page'],
    ['connect', 'pair', `${url}/#pair=${code}`],
  ]) {
    const result = await runCli(machine.home, machine.configDirectory, args)
    assert.equal(result.code, 1)
    assert.match(result.stderr, /^canvas: cannot reach Canvas; check that the server is running/u)
    assert.doesNotMatch(result.stderr, new RegExp(`ECONNREFUSED|${port}|${code}`, 'u'))
  }
})

test('a Canvas that never answers fails the command in time', { timeout: 30_000 }, async (t) => {
  // One accepts the connection and says nothing; the other opens the WebSocket and stays silent.
  const frozen = createNetServer((socket) => void socket.resume().on('error', () => {}))
  const silent = createHttpServer()
  const sockets = new WebSocketServer({ server: silent })
  t.after(async () => {
    for (const socket of sockets.clients) socket.terminate()
    await silent[Symbol.asyncDispose]()
    await frozen[Symbol.asyncDispose]()
  })
  for (const server of [frozen, silent]) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as { port: number }
    const machine = await pairMachine(t, `http://127.0.0.1:${port}`)
    const result = await runCli(machine.home, machine.configDirectory, ['assets', 'ls'], hurried)
    assert.deepEqual([result.code, result.stderr], [1, 'canvas: Canvas did not answer in time\n'])
  }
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

test('a build this machine cannot install safely is refused by name', async (t) => {
  const bytes = Buffer.from('console.log("must never run")\n')
  const server = await machineServer(t, { mode: 'upgrade', bytes, hash: hash('sha256', bytes) })
  const machine = await pairMachine(t, server.url)
  const payloads = join(machine.home, '.local/share/canvas/cli')
  await mkdir(payloads, { recursive: true })
  await chmod(payloads, 0o777)
  const result = await runCli(machine.home, machine.configDirectory, [
    'open',
    'https://example.test/page',
  ])
  assert.deepEqual(
    [result.code, result.stdout, result.stderr],
    [1, '', 'canvas: Canvas CLI path is unsafe; leaving it untouched\n'],
  )
})

async function startForeground(
  t: TestContext,
  machine: Awaited<ReturnType<typeof pairMachine>>,
  hooks = 'console.log(process.pid)',
) {
  const child = spawn(process.execPath, cliArgs(['connect'], hooks), {
    cwd: machine.home,
    env: machineEnvironment(machine.home, machine.configDirectory),
  })
  let stdout = ''
  child.stdout.on('data', (data) => (stdout += data))
  let stderr = ''
  child.stderr.on('data', (data) => (stderr += data))
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  })
  const deadline = Date.now() + 10_000
  while (!stderr.includes('canvas: connected to Fixture')) {
    if (Date.now() > deadline) assert.fail(`foreground never connected: ${stderr}`)
    await sleep(25)
  }
  return Object.assign(child, { output: () => stdout, diagnostics: () => stderr })
}

test('a dropped foreground reconnects, then yields to its replacement without retrying', async (t) => {
  const server = await machineServer(t, { mode: 'ready' })
  const machine = await pairMachine(t, server.url)
  const first = await startForeground(t, machine)
  const reconnected = once(server.sockets, 'connection', { signal: AbortSignal.timeout(10_000) })
  for (const socket of server.sockets.clients) socket.terminate()
  await reconnected
  const exit = once(first, 'close', { signal: AbortSignal.timeout(10_000) })
  const second = await startForeground(t, machine)
  assert.deepEqual(await exit, [0, null])
  assert.doesNotMatch(first.diagnostics(), /updating/u)
  const commands = await Promise.all(
    [1, 2].map(() =>
      runCli(machine.home, machine.configDirectory, ['open', 'https://example.test/']),
    ),
  )
  assert.deepEqual(
    commands.map((run) => run.code),
    [0, 0],
  )
  assert.equal(server.hellos.filter((hello) => hello.role === 'foreground').length, 3)
  assert.equal(second.exitCode, null)
  assert.equal(server.sockets.clients.size, 1)
})

test('a foreground connects again when the pings of its connection stop', async (t) => {
  const server = await machineServer(t, { mode: 'ready' })
  const machine = await pairMachine(t, server.url)
  await startForeground(t, machine, hurried)
  const [socket] = server.sockets.clients
  for (let count = 0; count < 20; count++) {
    socket!.ping()
    await sleep(100)
  }
  assert.equal(server.hellos.length, 1, 'a connection that is pinged stays')
  await once(server.sockets, 'connection', { signal: AbortSignal.timeout(10_000) })
})

test(
  'successive foreground upgrades preserve the original POSIX process',
  { skip: process.platform === 'win32' },
  async (t) => {
    const bundle = (
      await build({
        ...bundleOptions(),
        entryPoints: ['cli/main.ts'],
        write: false,
        outfile: 'canvas.mjs',
        logLevel: 'silent',
      })
    ).outputFiles[0]!.contents
    const text = Buffer.from(bundle).toString('utf8')
    const shebang = text.startsWith('#!') ? text.indexOf('\n') + 1 : 0
    const builds = [1, 2].map((version) => {
      const bytes = Buffer.from(
        text.slice(0, shebang) +
          `// version ${version}\nconsole.log(process.pid)\n` +
          text.slice(shebang),
      )
      return { bytes, hash: hash('sha256', bytes) }
    })
    const options = { mode: 'upgrade' as const, ...builds[0] }
    const server = await machineServer(t, options)
    const machine = await pairMachine(t, server.url)
    let count = 0
    server.sockets.on('connection', () => {
      if (++count === 3) Object.assign(options, builds[1])
      if (count === 5) Object.assign(options, { mode: 'ready' })
    })
    const child = await startForeground(t, machine)
    const closed = once(child, 'close', { signal: AbortSignal.timeout(10_000) })
    const disconnected = once([...server.sockets.clients][0], 'close', {
      signal: AbortSignal.timeout(10_000),
    })
    child.kill()
    await Promise.all([closed, disconnected])
    const { version } = buildInfo
    const [first, second] = builds.map(({ hash }) => `${version} (${hash.slice(0, 7)})`)
    assert.equal(
      child.diagnostics(),
      `canvas: updating ${version} → ${first}\n` +
        `canvas: updating ${first} → ${second}\n` +
        'canvas: connected to Fixture\n',
    )
    assert.deepEqual(child.output().trim().split('\n'), Array(3).fill(String(child.pid)))
    assert.deepEqual(
      server.hellos.map(({ build }) => (build as { hash: string }).hash),
      ['', ...builds.map((b) => b.hash)],
    )
  },
)

test('a foreground connection answers the machine operations the server asks for', async (t) => {
  const server = await machineServer(t, { mode: 'ready' })
  const machine = await pairMachine(t, server.url)
  const file = join(machine.home, 'present.txt')
  await writeFile(file, 'present')
  const child = await startForeground(t, machine)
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
  child.kill('SIGTERM')
  await once(child, 'close')
})

test('the connect command refuses a bad pairing without a stack trace or the code', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'canvas-connect-pair-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  for (const args of [
    ['https://canvas.example/#pair=synthetic'],
    ['https://canvas.example/#pair=synthetic', 'unexpected'],
  ]) {
    const result = await runCli(home, join(home, 'config'), ['connect', 'pair', ...args])
    assert.equal(result.code, 2)
    assert.doesNotMatch(result.stderr, /synthetic|\n +at /u)
  }
})
