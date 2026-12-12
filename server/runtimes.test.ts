import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createServer, type Server } from 'node:net'
import {
  existsSync,
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { cliArgs, cliEntry } from '../cli/test-cli.ts'
import { herdrApiRequest } from './herdr/api.ts'
import {
  createSpace,
  createWindow,
  listResources,
  probeRuntime,
  runtimeSockets,
  withProgress,
  type RuntimeResource,
} from './runtimes.ts'
import { parseSshTarget, shellQuote, sshOptions } from './connection-command.ts'
import { releaseConnection } from './lifecycle.ts'
import type { Connection } from './state.ts'
import { testConnectionId } from './test-ids.ts'
import { testRuntimeConnection } from './test-runtime.ts'
import { stubMachines } from './test-machines.ts'

const sourceRoot = fileURLToPath(new URL('../', import.meta.url))
/** The machine layer the runtime adapters ask; each test records and clears what it asked. */
const machine = stubMachines()
after(() => machine.close())

const listening = (server: Server, path: string) =>
  new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => {
      server.off('error', reject)
      resolve()
    })
  })
const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()))

test('SSH arguments reject credentials, options and shell metacharacters', () => {
  assert.deepEqual(parseSshTarget('ssh://alice@example.test:2222'), {
    destination: 'alice@example.test',
    port: '2222',
  })
  assert.deepEqual(parseSshTarget('workbox'), {
    destination: 'workbox',
  })
  assert.equal(parseSshTarget('ssh://[::1]:2200').destination, '[::1]')
  for (const target of [
    '-oProxyCommand=x',
    'host;touch-file',
    'ssh://a:EXAMPLE@host',
    'ssh://host/path',
    'ssh://host?x',
    'ssh://host#x',
    'ssh://-host',
    'ssh://a%0ab@host',
  ]) {
    assert.throws(() => parseSshTarget(target), Error, target)
  }
  const value = "a'; $(touch /tmp/not-executed) `whoami`\n"
  assert.equal(
    execFileSync('sh', ['-c', `printf %s ${shellQuote(value)}`], {
      encoding: 'utf8',
    }),
    value,
  )
})

test('the SSH launcher forwards the machine socket and attaches no terminal', () => {
  const connection: Connection = {
    id: testConnectionId(),
    name: 'Remote',
    transport: 'ssh',
    target: 'ssh://alice@example.test:2222',
    sshIdentityFile: '/home/alice/.ssh/id_ed25519',
    sshKnownHostsFile: '/home/alice/.ssh/known_hosts',
  }
  // As machine.ts starts `canvas connect` on an SSH machine: one reverse forward, then the command.
  const forward = '/home/alice/.local/state/canvas/connect.sock:127.0.0.1:3010'
  const args = sshOptions(connection, ['-R', forward])
  assert.deepEqual(args.slice(0, 2), ['-T', '-o'], 'SSH runs without a terminal')
  assert(args.includes('BatchMode=yes') && args.includes('StrictHostKeyChecking=yes'))
  assert.deepEqual(args.slice(args.indexOf('-p'), args.indexOf('-p') + 2), ['-p', '2222'])
  assert.deepEqual(args.slice(args.indexOf('-i'), args.indexOf('-i') + 2), [
    '-i',
    '/home/alice/.ssh/id_ed25519',
  ])
  assert(args.includes('IdentitiesOnly=yes'))
  assert(args.includes('UserKnownHostsFile="/home/alice/.ssh/known_hosts"'))
  // The forward belongs to the connection, and the command after `--` runs on the machine.
  assert.deepEqual(args.slice(-4), ['-R', forward, '--', 'alice@example.test'])
})

test('runtime sockets are asked of the machine that owns the connection', async (t) => {
  // Discovery canonicalizes: keep the fixture's paths canonical from the start.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'canvas-sockets-')))
  const connection: Connection = { id: testConnectionId(), name: 'Sockets', transport: 'local' }
  const herdrSocket = join(root, 'herdr.sock')
  const coreSocket = join(root, 'core.sock')
  const herdr = testRuntimeConnection(connection, { herdrSocket })
  const core = testRuntimeConnection(connection, { runtime: 'hc', herdrSocket: coreSocket })
  const servers = [createServer(() => {}), createServer(() => {}), createServer(() => {})]
  await Promise.all([
    listening(servers[0]!, herdrSocket),
    listening(servers[1]!, join(root, 'herdr-client.sock')),
    listening(servers[2]!, coreSocket),
  ])
  t.after(async () => {
    releaseConnection(connection.id)
    await Promise.all(servers.map(close))
    rmSync(root, { recursive: true, force: true })
  })
  // A fixture never gives a runtime its connection's id: routing confusion cannot hide.
  assert.notEqual(herdr.id, connection.id)
  machine.requests.length = 0

  assert.deepEqual(await runtimeSockets(herdr), [herdrSocket, join(root, 'herdr-client.sock')])
  assert.deepEqual(await runtimeSockets(core), [coreSocket])
  assert.deepEqual(machine.requests, [
    {
      connectionId: connection.id,
      request: { operation: 'discover-runtime', runtime: 'herdr', socket: herdrSocket },
    },
    {
      connectionId: connection.id,
      request: { operation: 'discover-runtime', runtime: 'hc', socket: coreSocket },
    },
  ])
})

test('a probe answers online with the server version, offline without one', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-probe-'))
  const connection: Connection = { id: testConnectionId(), name: 'Probe', transport: 'local' }
  const socket = join(root, 'herdr.sock')
  const api = createServer((peer) => {
    let input = ''
    peer.on('data', (chunk) => {
      input += chunk.toString()
      if (!input.includes('\n')) return
      const request = JSON.parse(input.split('\n')[0]!)
      peer.end(
        JSON.stringify({
          id: request.id,
          result: {
            snapshot: {
              version: '0.9.5-probe.fixture',
              protocol: 888,
              workspaces: [],
              tabs: [],
              layouts: [],
              panes: [],
              agents: [],
            },
          },
        }) + '\n',
      )
    })
  })
  const client = createServer((peer) => peer.destroy())
  await Promise.all([listening(api, socket), listening(client, join(root, 'herdr-client.sock'))])
  t.after(async () => {
    releaseConnection(connection.id)
    await Promise.all([close(api), close(client)])
    rmSync(root, { recursive: true, force: true })
  })
  const runtime = testRuntimeConnection(connection, { herdrSocket: socket })
  assert.deepEqual(await probeRuntime(runtime), {
    status: 'online',
    serverVersion: '0.9.5-probe.fixture',
  })
  const missing = testRuntimeConnection(connection, { herdrSocket: join(root, 'missing.sock') })
  assert.deepEqual(await probeRuntime(missing), { status: 'offline' })
  // An aborted probe is cancelled, not reported offline.
  const cancelled = new AbortController()
  cancelled.abort(new Error('cancelled'))
  await assert.rejects(
    probeRuntime(
      testRuntimeConnection(connection, { herdrSocket: join(root, 'missing.sock') }),
      cancelled.signal,
    ),
    /cancelled/u,
  )
})

test("discovery selects each tab's remembered pane rather than global focus or the first title", async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-tab-titles-'))
  const connection: Connection = { id: testConnectionId(), name: 'Titles', transport: 'local' }
  const runtime = testRuntimeConnection(connection, {
    herdrSocket: join(root, 'herdr.sock'),
  })
  const requests: string[] = []
  const snapshot = {
    workspaces: [{ workspace_id: 'space', label: 'Space' }],
    tabs: ['single', 'split', 'foreground'].map((tab_id, index) => ({
      workspace_id: 'space',
      tab_id,
      label: String(index + 1),
    })),
    layouts: [
      { tab_id: 'single', focused_pane_id: 'only' },
      { tab_id: 'split', focused_pane_id: 'second' },
      { tab_id: 'foreground', focused_pane_id: 'current' },
    ],
    panes: [
      {
        tab_id: 'single',
        pane_id: 'only',
        focused: false,
        terminal_title_stripped: 'Background shell',
      },
      {
        tab_id: 'split',
        pane_id: 'first',
        focused: false,
        terminal_title_stripped: 'Different task',
      },
      {
        tab_id: 'split',
        pane_id: 'second',
        focused: false,
        terminal_title_stripped: 'Selected task',
      },
      {
        tab_id: 'foreground',
        pane_id: 'current',
        focused: true,
        terminal_title_stripped: 'Foreground shell',
      },
    ],
    agents: [],
  }
  const api = createServer((socket) => {
    let input = ''
    socket.on('data', (chunk) => {
      input += chunk.toString()
      if (!input.includes('\n')) return
      const request = JSON.parse(input.split('\n')[0]!)
      requests.push(request.method)
      socket.end(JSON.stringify({ id: request.id, result: { snapshot } }) + '\n')
    })
  })
  let attaches = 0
  const endpoint = createServer((socket) => {
    attaches++
    socket.destroy()
  })
  await Promise.all([
    listening(api, runtime.herdrSocket!),
    listening(endpoint, join(root, 'herdr-client.sock')),
  ])
  t.after(async () => {
    releaseConnection(connection.id)
    await Promise.all([close(api), close(endpoint)])
    rmSync(root, { recursive: true, force: true })
  })
  machine.streams.length = 0
  const windows = async () => (await listResources(runtime)).spaces[0]!.windows
  assert.deepEqual(
    (await windows()).map((window) => window.panes.find((pane) => pane.active)?.terminalTitle),
    ['Background shell', 'Selected task', 'Foreground shell'],
  )
  // Every read of the runtime opened one stream, on the connection that owns it.
  assert(machine.streams.length > 0)
  assert(machine.streams.every(({ connectionId }) => connectionId === connection.id))
  assert(machine.streams.every(({ request }) => request.kind === 'socket'))
  snapshot.panes[2]!.terminal_title_stripped = ''
  const cleared = (await windows())[1]!
  assert.equal(cleared.panes.find((pane) => pane.active)?.id, 'second')
  assert.equal(
    cleared.panes.find((pane) => pane.active)?.terminalTitle,
    '',
    "clearing a title never borrows another pane's title",
  )
  snapshot.layouts[1]!.focused_pane_id = 'first'
  assert.equal(
    (await windows())[1]!.panes.find((pane) => pane.active)?.terminalTitle,
    'Different task',
  )
  snapshot.layouts[1]!.focused_pane_id = 'missing'
  assert.equal(
    (await windows())[1]!.panes.some((pane) => pane.active),
    false,
    'invalid layout identity cannot guess a title',
  )
  assert(requests.every((method) => method === 'session.snapshot'))
  assert.equal(attaches, 0, 'title discovery never attaches or changes native focus')
})

test('official herdr preserves inactive single and split tab titles without attaching a Canvas terminal', async (t) => {
  const binary = process.env.CANVAS_TEST_HERDR_SERVER_BINARY
  if (!binary) {
    t.skip('Set CANVAS_TEST_HERDR_SERVER_BINARY to an unmodified upstream server')
    return
  }
  const root = mkdtempSync(join(tmpdir(), 'canvas-title-native-')),
    config = join(root, 'config')
  mkdirSync(join(config, 'herdr'), { recursive: true })
  writeFileSync(
    join(config, 'herdr/config.toml'),
    'onboarding=false\n[terminal]\ndefault_shell="/bin/sh"\nshell_mode="non_login"\n',
  )
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    USER: 'fixture',
    SHELL: '/bin/sh',
    TERM: 'xterm-256color',
    LANG: 'C.UTF-8',
    XDG_CONFIG_HOME: config,
    XDG_STATE_HOME: join(root, 'state'),
  }
  const native = spawn(binary, ['--session', 'titles', 'server'], { env, stdio: 'ignore' })
  const connection: Connection = {
    id: testConnectionId(),
    name: 'Isolated titles',
    transport: 'local',
  }
  const runtime = testRuntimeConnection(connection, {
    name: 'herdr',
    herdrSocket: join(config, 'herdr/sessions/titles/herdr.sock'),
  })
  t.after(async () => {
    releaseConnection(connection.id)
    if (native.exitCode === null && native.signalCode === null) {
      const ended = new Promise<void>((resolve) => native.once('exit', () => resolve()))
      native.kill()
      const timer = setTimeout(() => native.kill('SIGKILL'), 3000)
      await ended
      clearTimeout(timer)
    }
    rmSync(root, { recursive: true, force: true })
  })
  const until = async (check: () => Promise<boolean>, message: string) => {
    const deadline = Date.now() + 10000
    while (!(await check())) {
      assert(Date.now() < deadline && native.exitCode === null, message)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  await until(
    async () => (await listResources(runtime)).status === 'online',
    'isolated official herdr did not start',
  )
  const space = await createSpace(runtime, 'Titles'),
    split = await createWindow(runtime, space.spaceId, '2'),
    foreground = await createWindow(runtime, space.spaceId, '3')
  const snapshot = async () =>
    (await herdrApiRequest(runtime.herdrSocket!, 'session.snapshot')).snapshot as {
      focused_tab_id: string
      focused_pane_id: string
      panes: Array<{
        pane_id: string
        tab_id: string
        focused: boolean
        terminal_title_stripped?: string
      }>
    }
  const first = await snapshot(),
    only = first.panes.find((pane) => pane.tab_id === space.windowId)!,
    left = first.panes.find((pane) => pane.tab_id === split.windowId)!
  await herdrApiRequest(runtime.herdrSocket!, 'pane.split', {
    target_pane_id: left.pane_id,
    direction: 'right',
    focus: false,
  })
  const right = (await snapshot()).panes.find(
    (pane) => pane.tab_id === split.windowId && pane.pane_id !== left.pane_id,
  )!
  const setTitle = (paneId: string, title: string) =>
    herdrApiRequest(runtime.herdrSocket!, 'pane.send_text', {
      pane_id: paneId,
      text: `printf '\\033]0;${title}\\007'\r`,
    })
  for (const [paneId, title] of [
    [only.pane_id, 'Single task'],
    [left.pane_id, 'Left task'],
    [right.pane_id, 'Right task'],
  ])
    await setTitle(paneId!, title!)
  await until(
    async () =>
      (await snapshot()).panes.find((pane) => pane.pane_id === right.pane_id)
        ?.terminal_title_stripped === 'Right task',
    'native OSC titles did not arrive',
  )
  await herdrApiRequest(runtime.herdrSocket!, 'pane.focus', { pane_id: right.pane_id })
  await herdrApiRequest(runtime.herdrSocket!, 'tab.focus', { tab_id: foreground.windowId })
  const before = await snapshot()
  assert(
    before.panes
      .filter((pane) => [space.windowId, split.windowId].includes(pane.tab_id))
      .every((pane) => !pane.focused),
    'inactive API panes reproduce the missing-title condition',
  )
  const windows = (await listResources(runtime)).spaces.find(
    (item) => item.id === space.spaceId,
  )!.windows
  assert.equal(
    windows.find((window) => window.id === space.windowId)!.panes.find((pane) => pane.active)
      ?.terminalTitle,
    'Single task',
  )
  assert.equal(
    windows.find((window) => window.id === split.windowId)!.panes.find((pane) => pane.active)
      ?.terminalTitle,
    'Right task',
  )
  const after = await snapshot()
  assert.equal(after.focused_tab_id, before.focused_tab_id)
  assert.equal(after.focused_pane_id, before.focused_pane_id)
  await setTitle(right.pane_id, '')
  await until(
    async () =>
      !(await snapshot()).panes.find((pane) => pane.pane_id === right.pane_id)
        ?.terminal_title_stripped,
    'native title did not clear',
  )
  const cleared = (await listResources(runtime)).spaces
    .find((item) => item.id === space.spaceId)!
    .windows.find((window) => window.id === split.windowId)!
  assert.equal(cleared.panes.find((pane) => pane.active)?.terminalTitle, '')
})

function launcherFixture(t: import('node:test').TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'canvas-launcher-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return {
    root,
    target: join(root, '.local/bin/canvas'),
    /** Runs the CLI's `ready` step with this fixture's home, as a connection does. */
    ready: (node = process.execPath, home = root) =>
      spawnSync(process.execPath, cliArgs(['internal', 'ready', node]), {
        env: { HOME: home, PATH: '/usr/bin:/bin' },
        encoding: 'utf8',
      }),
  }
}

test('Canvas writes or refreshes only its own launcher and leaves an identical one untouched', async (t) => {
  const { root, target, ready } = launcherFixture(t)
  const results = await Promise.all(
    Array.from(
      { length: 12 },
      () =>
        new Promise<number | null>((resolve) =>
          spawn(process.execPath, cliArgs(['internal', 'ready', process.execPath]), {
            env: { HOME: root, PATH: '/usr/bin:/bin' },
            stdio: 'ignore',
          }).once('close', resolve),
        ),
    ),
  )
  assert.deepEqual(new Set(results), new Set([0]))
  const launcher = readFileSync(target, 'utf8')
  assert(launcher.startsWith('#!/bin/sh\n# @easelyard/canvas managed launcher\n'))
  assert(launcher.includes(shellQuote(process.execPath)) && launcher.includes(shellQuote(cliEntry)))
  assert.equal(statSync(target).mode & 0o777, 0o755)
  assert.deepEqual(readdirSync(dirname(target)), ['canvas'], 'no temporary files remain')
  const original = statSync(target)
  assert.equal(ready().status, 0)
  assert.equal(statSync(target).ino, original.ino, 'an identical launcher is not rewritten')
  assert.equal(ready('/opt/other/bin/node').status, 0)
  assert(
    readFileSync(target, 'utf8').includes("'/opt/other/bin/node'"),
    'a new Node.js path refreshes it',
  )
  const run = spawnSync(target, ['version'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })
  assert.notEqual(run.status, 0, 'the launcher runs exactly the Node.js it names')
  assert.equal(ready('relative/node').status, 1)
})

test('an existing canvas command Canvas did not write stays untouched', (t) => {
  const { root, target, ready } = launcherFixture(t)
  mkdirSync(dirname(target), { recursive: true })
  const original = Buffer.from('#!/bin/sh\n# owned or unrelated existing command\n')
  for (const kind of ['file', 'symlink', 'broken']) {
    rmSync(target, { force: true })
    if (kind === 'file') writeFileSync(target, original, { mode: 0o755 })
    else symlinkSync(join(root, kind === 'symlink' ? 'npm-entry' : 'missing'), target)
    if (kind === 'symlink') writeFileSync(join(root, 'npm-entry'), original, { mode: 0o755 })
    assert.equal(ready().status, 0)
    if (kind === 'broken') assert.equal(lstatSync(target).isSymbolicLink(), true)
    else assert.deepEqual(readFileSync(target), original)
  }
})

test('the launcher steps aside under symlinked or world-writable parents, and the payload stays ready', (t) => {
  const { root, ready } = launcherFixture(t)
  for (const kind of ['symlink', 'writable']) {
    const home = join(root, kind)
    mkdirSync(join(home, '.local'), { recursive: true })
    if (kind === 'symlink') {
      mkdirSync(join(home, 'elsewhere'))
      symlinkSync(join(home, 'elsewhere'), join(home, '.local/bin'))
    } else {
      mkdirSync(join(home, '.local/bin'))
      chmodSync(join(home, '.local/bin'), 0o777)
    }
    const result = ready(process.execPath, home)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).launcher, false)
    assert(!existsSync(join(home, '.local/bin/canvas')))
    assert(!existsSync(join(home, 'elsewhere/canvas')))
  }
})

test('owner-managed group-writable parents retain their permissions', (t) => {
  const { root, target, ready } = launcherFixture(t)
  for (const directory of [join(root, '.local'), dirname(target)]) {
    mkdirSync(directory, { recursive: true })
    chmodSync(directory, 0o775)
  }
  assert.equal(ready().status, 0)
  assert.equal(statSync(dirname(target)).mode & 0o777, 0o775)
  assert.equal(statSync(target).mode & 0o777, 0o755)
})

test('a payload installs only under its own content hash, once', (t) => {
  const { root } = launcherFixture(t)
  const cli = join(root, '.local/share/canvas/cli')
  const incoming = (bytes: string) => {
    mkdirSync(cli, { recursive: true, mode: 0o700 })
    const directory = mkdtempSync(join(cli, '.incoming.'))
    writeFileSync(join(directory, 'canvas.mjs'), bytes)
    return join(directory, 'canvas.mjs')
  }
  const install = (payload: string, hash: string) =>
    spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '--eval',
        `
      process.argv[1] = ${JSON.stringify(payload)}
      const { install } = await import(${JSON.stringify(join(sourceRoot, 'cli/internal/install.ts'))})
      console.log(JSON.stringify(await install(${JSON.stringify(hash)}, ${JSON.stringify(process.execPath)}, ${JSON.stringify(payload)})))
    `,
      ],
      { cwd: sourceRoot, env: { HOME: root, PATH: '/usr/bin:/bin' }, encoding: 'utf8' },
    )
  const body = 'export {}\n',
    hash = createHash('sha256').update(body).digest('hex')
  const wrong = install(incoming(body), '0'.repeat(64))
  assert.notEqual(wrong.status, 0)
  assert.match(wrong.stderr, /checksum mismatch/u)
  assert(!existsSync(join(cli, '0'.repeat(64))))
  const first = install(incoming(body), hash)
  assert.equal(first.status, 0, first.stderr)
  assert.equal(JSON.parse(first.stdout).payload, join(cli, hash, 'canvas.mjs'))
  assert.equal(readFileSync(join(cli, hash, 'canvas.mjs'), 'utf8'), body)
  const again = install(incoming(body), hash)
  assert.equal(again.status, 0, again.stderr)
  assert.deepEqual(
    readdirSync(cli).filter((name) => name.startsWith('.incoming.')),
    [],
    'a payload already in place wins and the duplicate upload is removed',
  )
})

test('a listing carries the progress its open windows report, and only theirs', () => {
  const window = (id: string) => ({ id, name: id, status: 'unknown' as const, panes: [] })
  const resource: RuntimeResource = {
    id: 'runtime',
    name: 'Herdr',
    runtime: 'herdr',
    readAt: 0,
    readSequence: 0,
    status: 'online',
    spaces: [{ id: 'space', name: 'Space', windows: [window('open'), window('closed')] }],
  }
  assert.equal(withProgress(resource, new Map()), resource)
  const listed = withProgress(resource, new Map([['open', { state: 'normal', value: 40 }]]))
  assert.deepEqual(
    listed.spaces[0]!.windows.map((item) => item.progress),
    [{ state: 'normal', value: 40 }, undefined],
  )
  assert.equal(resource.spaces[0]!.windows[0]!.progress, undefined, 'the listing is not changed')
})
