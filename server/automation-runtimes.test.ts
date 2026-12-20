// `canvas automation`'s terminal control on each runtime, against isolated official servers: what
// Core does is the reference, and herdr does as much of it as its API allows.
import { setTimeout as sleep } from 'node:timers/promises'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CoreRpc } from './core/rpc.ts'
import { herdrApiRequest } from './herdr/api.ts'
import { releaseConnection } from './lifecycle.ts'
import { snapshot, terminalControl } from './runtimes.ts'
import type { Connection, RuntimeConnection } from './state.ts'
import { testRuntimeConnection } from './test-runtime.ts'
import { stubMachines } from './test-machines.ts'

/** The machine layer each runtime's control asks; it reaches the fixture's own native sockets. */
const machine = stubMachines()
after(() => machine.close())

const delay = (ms = 50) => sleep(ms)
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, label: string) {
  let last: T | undefined
  for (let i = 0; i < 200; i++) {
    last = await read().catch(() => undefined as T)
    if (last !== undefined && done(last)) return last
    await delay()
  }
  assert.fail(`${label}: ${JSON.stringify(last)}`)
}
async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGTERM')
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
  await exited
  clearTimeout(timer)
}

test(
  'Core: read, send, keys, wait and interrupt drive a terminal as hc does',
  { timeout: 60_000 },
  async (t) => {
    const binary = process.env.CANVAS_TEST_CORE_BINARY
    if (!binary)
      return t.skip('Set CANVAS_TEST_CORE_BINARY to an official isolated herdr-core 0.1.23')
    const root = await mkdtemp(join(tmpdir(), 'cv-automation-core-'))
    const socket = join(root, 'core.sock')
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      USER: 'fixture',
      LANG: 'C.UTF-8',
      TERM: 'xterm-256color',
      HC_SESSION: 'canvas-automation',
      HC_SOCKET: socket,
      XDG_CONFIG_HOME: join(root, 'config'),
      XDG_STATE_HOME: join(root, 'state'),
      XDG_RUNTIME_DIR: join(root, 'run'),
    }
    for (const path of ['config/herdr-core', 'state', 'run'])
      await mkdir(join(root, path), { recursive: true, mode: 0o700 })
    await writeFile(
      join(root, 'config/herdr-core/config.toml'),
      'shell = ["/bin/sh"]\nnotes = false\nheadless = "90x25"\n',
    )
    const core = spawn(binary, ['serve'], { env, stdio: 'ignore' })
    const connection: Connection = {
      id: 'automation-core',
      name: 'Core',
      transport: 'local',
    }
    const runtime: RuntimeConnection = testRuntimeConnection(connection, {
      name: 'Core',
      runtime: 'hc',
      herdrSocket: socket,
    })
    t.after(async () => {
      releaseConnection(runtime.connectionId)
      // Core keeps its terminals in a holder of their own, which outlives `serve` unless Core is
      // told to stop, as the Core fixture does.
      const owner = await CoreRpc.connect(socket, { timeoutMs: 1000 }).catch(() => undefined)
      await owner?.call('server.stop', {}, { timeoutMs: 1000 }).catch(() => {})
      owner?.close()
      await stop(core)
      await rm(root, { recursive: true, force: true })
    })
    const rpc = await until(
      () => CoreRpc.connect(socket),
      (value) => !!value,
      'isolated core did not start',
    )
    const { address } = await rpc.call<{ address: string }>('terminal.run', {
      argv: ['/bin/sh'],
      env: { PS1: 'P> ' },
    })
    rpc.close()
    // CLI-created PTYs are native control targets without appearing in the shared app layout.
    assert.deepEqual((await snapshot(runtime)).spaces, [])
    const control = terminalControl(runtime)
    const signal = new AbortController().signal
    // Input goes through a gate the runtime opens as it writes; this one always lets it.
    let gated = 0
    const input = { signal, ready: () => void gated++ }
    const caller = 'canvas:test-session'
    await control.send(runtime, address, 'echo core-$((40+2))', { caller }, input)
    await until(
      () => control.read(runtime, address, 10, signal),
      (read) => read.text.includes('core-42'),
      'the sent command ran',
    )
    const waited = await control.wait(
      runtime,
      address,
      { caller, timeout: 1, output: 'never' },
      signal,
    )
    assert.deepEqual(
      [waited.ended, waited.reason],
      [false, 'timeout'],
      'a wait that runs out checks in',
    )
    // Do not race the shell starting the foreground job or returning to its prompt.
    const screen = () => control.read(runtime, address, undefined, signal)
    await control.send(
      runtime,
      address,
      "sh -c 'echo ready-$((1+1)); exec sleep 30'",
      { caller },
      input,
    )
    await until(screen, (read) => read.text.includes('ready-2'), 'the foreground job started')
    await control.keys(runtime, address, ['ctrl+c'], { caller, input })
    await until(
      screen,
      (read) => read.text.trimEnd().endsWith('P>'),
      'ctrl+c returned to the shell',
    )
    await control.send(runtime, address, 'echo after-$((1+1))', { caller }, input)
    await until(
      screen,
      (read) => read.text.includes('after-2'),
      'ctrl+c stopped the sleep and the shell took the next line',
    )
    const stopped = await control.interrupt(runtime, address, { timeout: 1, input })
    assert.equal(stopped.key, 'ctrl+c', 'a program without status is stopped with ctrl+c')
    assert.equal(gated, 5, 'every input passed the gate once')
    const shut = {
      signal,
      ready: () => {
        throw new Error('taken back')
      },
    }
    await assert.rejects(
      control.send(runtime, address, 'echo never-typed', { caller }, shut),
      /taken back/u,
    )
    await sleep(500)
    assert.doesNotMatch((await control.read(runtime, address, 20, signal)).text, /never-typed/u)
    await assert.rejects(
      control.read(runtime, 'tnone', undefined, signal),
      (error: Error & { kind?: string }) => {
        assert.equal(error.kind, 'not_found')
        return true
      },
    )
  },
)

test(
  'herdr: the same control on its pane API, with its weaker send',
  { timeout: 60_000 },
  async (t) => {
    const binary = process.env.CANVAS_TEST_HERDR_SERVER_BINARY
    if (!binary)
      return t.skip('Set CANVAS_TEST_HERDR_SERVER_BINARY to an unmodified upstream server')
    const root = await mkdtemp(join(tmpdir(), 'cv-automation-herdr-'))
    for (const flavor of ['herdr', 'herdr-dev']) {
      await mkdir(join(root, 'config', flavor), { recursive: true })
      await writeFile(
        join(root, 'config', flavor, 'config.toml'),
        'onboarding = false\n[terminal]\ndefault_shell = "/bin/sh"\nshell_mode = "non_login"\n',
      )
    }
    const session = 'canvas-automation'
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      USER: 'test',
      SHELL: '/bin/sh',
      PS1: 'P> ',
      TERM: 'xterm-256color',
      LANG: 'C.UTF-8',
      XDG_CONFIG_HOME: join(root, 'config'),
      XDG_STATE_HOME: join(root, 'state'),
    }
    const socket = join(root, 'config', 'herdr', 'sessions', session, 'herdr.sock')
    const server = spawn(binary, ['--session', session, 'server'], { env, stdio: 'ignore' })
    const connection: Connection = {
      id: 'automation-herdr',
      name: 'herdr',
      transport: 'local',
    }
    const runtime = testRuntimeConnection(connection, {
      name: 'herdr',
      runtime: 'herdr',
      herdrSocket: socket,
      herdrSession: session,
    })
    t.after(async () => {
      releaseConnection(runtime.connectionId)
      await stop(server)
      await rm(root, { recursive: true, force: true })
    })
    const api = (method: string, params: Record<string, unknown> = {}) =>
      herdrApiRequest(socket, method, params)
    await until(
      () => api('ping'),
      (value) => !!value,
      'isolated herdr did not start',
    )
    await api('workspace.create', { focus: false })
    const snapshot = (await api('session.snapshot')).snapshot as {
      panes: Array<{ pane_id: string }>
    }
    const pane = snapshot.panes[0]!.pane_id
    const control = terminalControl(runtime)
    const signal = new AbortController().signal
    // Input goes through a gate the runtime opens as it writes; this one always lets it.
    let gated = 0
    const input = { signal, ready: () => void gated++ }
    const caller = 'canvas:test-session'
    const sent = await control.send(runtime, pane, 'echo herdr-$((40+2))', { caller }, input)
    assert.equal(sent.status, undefined, 'a send answers the input, not a status')
    const matched = await control.wait(
      runtime,
      pane,
      { caller, timeout: 10, output: 'herdr-42' },
      signal,
    )
    assert.deepEqual([matched.ended, matched.reason], [true, 'output'])
    assert.match((await control.read(runtime, pane, 10, signal)).text, /herdr-42/u)
    const missed = await control.wait(
      runtime,
      pane,
      { caller, timeout: 1, output: 'never' },
      signal,
    )
    assert.deepEqual([missed.ended, missed.reason], [false, 'timeout'])
    // A pane with no agent status counts as working, as in Core, until the wait runs out.
    const working = await control.wait(runtime, pane, { caller, timeout: 1 }, signal)
    assert.deepEqual([working.ended, working.reason], [false, 'timeout'])
    await control.keys(runtime, pane, ['ctrl+c'], { caller, input })
    assert.equal((await control.interrupt(runtime, pane, { input })).key, 'ctrl+c')
    await assert.rejects(control.read(runtime, 'w9:p9', undefined, signal), /not found/u)
    const shut = {
      signal,
      ready: () => {
        throw new Error('taken back')
      },
    }
    await assert.rejects(
      control.send(runtime, pane, 'echo never-typed', { caller }, shut),
      /taken back/u,
    )
    await sleep(500)
    assert.doesNotMatch((await control.read(runtime, pane, 20, signal)).text, /never-typed/u)
    // The TUI keeps tab IDs stable across renames and does not recycle a closed tab's ID.
    const tabs = async () =>
      ((await api('session.snapshot')).snapshot as { tabs: Array<{ tab_id: string }> }).tabs.map(
        (tab) => tab.tab_id,
      )
    const [workspace] = (
      (await api('session.snapshot')).snapshot as {
        workspaces: Array<{ workspace_id: string }>
      }
    ).workspaces
    const closed = (
      (await api('tab.create', { workspace_id: workspace!.workspace_id, focus: false })).tab as {
        tab_id: string
      }
    ).tab_id
    await api('tab.close', { tab_id: closed })
    const next = (
      (await api('tab.create', { workspace_id: workspace!.workspace_id, focus: false })).tab as {
        tab_id: string
      }
    ).tab_id
    assert.notEqual(next, closed)
    assert.ok(!(await tabs()).includes(closed))
  },
)
