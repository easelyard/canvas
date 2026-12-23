import { topology } from './runtimes.ts'
// Test fixtures: one machine's `canvas connect` for a connection, with no browser and no runtime
// process, and the CLI run from that connection in its terminals.
//
// The machine side is a real `/api/connect` endpoint over a Unix socket: command sockets
// authenticate with the connection's token and are handed to the one OpenDownloadService, so the
// CLI speaks the same command line protocol it would against a deployed server. `serve` offers the
// same command socket in-process, for tests that ask without starting a process.
import type { TestContext } from 'node:test'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createNetServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket, { createWebSocketStream, WebSocketServer } from 'ws'
import { AssetStore } from './assets.ts'
import { serveAssetRequest } from './cli-assets.ts'
import { AutomationService, type AutomationOptions } from './automation/service.ts'
import { cliRefusal, cliSettingsOf } from './cli-permissions.ts'
import { OpenDownloadService } from './open-download.ts'
import type {
  RuntimeListing,
  RuntimeSnapshot,
  TerminalControl,
  TerminalSnapshot,
} from './runtimes.ts'
import type { FollowListener, Following } from './runtime-follow.ts'
import type { Connection, Runtime, RuntimeConnection } from './model.ts'
import { Store } from './state.ts'
import { buildInfo } from './build-info.ts'
import { readMark } from './sequence.ts'
import { CONNECT_PATH, type ReadyFrame } from '../shared/connect.ts'
import { cliArgs } from '../cli/test-cli.ts'
import { saveConfig } from '../cli/config.ts'
import { testConnectionId, testRuntimeId } from './test-ids.ts'

const window = (id: string, name: string, more: string[] = []): TerminalSnapshot => ({
  id,
  name,
  status: 'idle',
  panes: [
    { id: `${id}-pane`, name: '1', active: true, status: 'idle' },
    ...more.map((pane, index) => ({
      id: pane,
      name: String(index + 2),
      active: false,
      status: 'idle' as const,
    })),
  ],
})

/** Waits for a server's socket to be listenable. */
const listening = (server: Server, path: string) =>
  new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => {
      server.off('error', reject)
      resolve()
    })
  })

/** One machine, its connection and runtime, and the CLI that runs from it. */
export async function connectFixture(t: TestContext) {
  // Herdr's discovery canonicalizes its sockets; so does the CLI before naming one, and the
  // server matches what the machine reports. All paths are canonical from the start.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'canvas-machine-')))
  const home = join(root, 'home'),
    work = join(root, 'work'),
    config = join(root, 'config')
  for (const directory of [home, work, join(config, 'herdr')])
    await mkdir(directory, { recursive: true })
  // Where herdr puts its sockets by default, so a process outside any pane finds them too. They
  // exist as Unix sockets, as a real machine's would.
  const nativeSocket = join(config, 'herdr', 'herdr.sock')
  const herdrSocket = createNetServer(() => {})
  const herdrClientSocket = createNetServer(() => {})
  await listening(herdrSocket, nativeSocket)
  await listening(herdrClientSocket, join(config, 'herdr', 'herdr-client.sock'))
  const connection: Connection = { id: testConnectionId(), name: 'Alpha', transport: 'local' }
  const store = new Store(join(root, 'canvas.db'))
  store.saveConnection(connection)
  const runtime = store.saveRuntime({
    id: testRuntimeId(),
    connectionId: connection.id,
    name: 'herdr',
    runtime: 'herdr',
    herdrSocket: nativeSocket,
  })
  const runtimeConnection: RuntimeConnection = store.requireRuntime(runtime.id).runtime
  const files = new AssetStore(root, store)
  // The origin window has a second pane, where another agent may run.
  const windows = [
    window('origin', 'agent', ['origin-second']),
    window('build', 'build'),
    window('docs', 'docs'),
  ]
  /**
   * While set, a read, a send or a wait waits for it, as a slow runtime would, saying it arrived;
   * a listing waits for what `listing` returns; a runtime that `fails` breaks once it has typed.
   */
  const slow: {
    listing?: () => Promise<void> | void
    read?: Promise<void>
    send?: Promise<void>
    wait?: Promise<void>
    reached?: () => void
    fails?: boolean
    /** What the screen says, when a test needs it to change between reads. */
    screen?: () => string
  } = {}
  const resources = async (): Promise<RuntimeSnapshot> => {
    // As a runtime's: when the read began, before the windows were looked at.
    const { at: readAt, sequence: readSequence } = readMark()
    await slow.listing?.()
    return {
      id: runtime.id,
      runtime: runtime.runtime,
      name: runtime.name,
      status: 'online',
      readAt,
      readSequence,
      spaces: [{ id: 'space', name: 'Space', terminals: [...windows] }],
    }
  }
  /** What the terminals were asked to do, as their runtime would have been. */
  const calls: Array<{ op: string; terminal: string; [key: string]: unknown }> = []
  const control: TerminalControl = {
    async read(_connection, terminal, lines) {
      slow.reached?.()
      await slow.read
      calls.push({ op: 'read', terminal, lines })
      return { text: slow.screen?.() ?? `screen of ${terminal}`, complete: true }
    },
    // As a runtime does: it opens the input's gate as it types, and types nothing if it is shut.
    async send(_connection, terminal, text, options, input) {
      slow.reached?.()
      await slow.send
      input.ready()
      calls.push({ op: 'send', terminal, text, caller: options.caller })
      if (slow.fails) throw new Error('the runtime broke')
      // A send told to wait runs on until the program stops, or until it is stopped.
      if (options.wait) await slow.wait
      return { status: 'idle' }
    },
    async keys(_connection, terminal, keys, { input }) {
      input.ready()
      calls.push({ op: 'keys', terminal, keys })
    },
    async wait(_connection, terminal, options) {
      slow.reached?.()
      await slow.wait
      calls.push({ op: 'wait', terminal, caller: options.caller })
      return { ended: true, reason: 'status', status: 'idle' }
    },
    async interrupt(_connection, terminal, { input }) {
      input.ready()
      calls.push({ op: 'interrupt', terminal })
      return { key: 'ctrl+c', outcome: 'stopped' }
    },
  }
  /** What each window's viewers were told of its automation, and what its recording marked. */
  const published: Array<{ terminalId: string; message: object }> = []
  const marks: Array<{ terminalId: string; label: string }> = []
  /**
   * The watches automation holds on connections, as `followTopology` would give them; while
   * `broken`, a new one is told at once that its watch broke, as a shared watch retrying is;
   * `close` closes one for good, as releasing its connections does.
   */
  const follows: Array<{
    connectionId: string
    listener: FollowListener<RuntimeListing>
    disposed: boolean
    close(): void
  }> = []
  const watch = { broken: false, boot: undefined as string | undefined }
  for (const item of windows) store.directory.register(runtime.id, 'space', item.id, item.name)
  const unused = () => {
    throw new Error('This fixture neither records nor streams')
  }
  const automationOptions = {
    store,
    snapshot: resources,
    control: () => control,
    follow: (followed: RuntimeConnection, listener: FollowListener<RuntimeListing>): Following => {
      let closed = false
      const follow = {
        connectionId: followed.connectionId,
        listener,
        disposed: false,
        close() {
          closed = true
          if (!follow.disposed) listener.closed?.()
        },
      }
      follows.push(follow)
      if (watch.broken) listener.failed(new Error('the watch broke before'))
      return {
        refresh() {},
        get closed() {
          return closed
        },
        [Symbol.dispose]: () => void (follow.disposed = true),
      }
    },
    terminals: {
      windowState: () => {},
      publish: async (terminalId, message) => void published.push({ terminalId, message }),
      announce: () => {},
    },
    recordings: {
      mark: (terminalId, label) => void marks.push({ terminalId, label }),
      current: () => null,
      start: unused,
      stop: unused,
      clip: unused,
    },
    live: { servers: () => [], current: () => null, start: unused, stop: unused },
  } satisfies AutomationOptions
  const automation = new AutomationService(automationOptions)
  // The machine's runtimes, as the server names the one a command came from.
  const runtimes = (connectionId: string): RuntimeConnection[] =>
    store
      .list<Runtime>('runtime')
      .filter((item) => item.connectionId === connectionId)
      .flatMap((item) => store.resolveRuntime(item.id)?.runtime ?? [])
  const service = new OpenDownloadService({
    createUpload: (metadata) => files.begin(metadata),
    readTemporary: (id, range) => files.readTemporary(id, range),
    directoryAuthority: async () => ({ hostName: '192.0.2.10', user: 'fixture', port: 22 }),
    topology: async (runtime) => topology(store, runtime, await resources()),
    recipient: async () => undefined,
    assets: (owner, runtimeId, window, header, socket) =>
      serveAssetRequest({ store, files, connection: owner, runtimeId, window }, header, socket),
    automation: (target, window, header, socket) =>
      automation.serve(target, window, header, socket),
    refusal: (target, kind) => cliRefusal(cliSettingsOf(store, target), kind),
    runtimes,
    // This machine has one herdr listening at the path discovery names.
    sockets: async () => [nativeSocket],
  })
  /** The machines `canvas connect` the fixture runs: command sockets over one Unix socket. */
  const commands = new Set<WebSocket>()
  const endpoint = join(root, 'connect.sock')
  const server = createHttpServer((_request, response) => response.writeHead(404).end())
  const sockets = new WebSocketServer({ server, path: CONNECT_PATH, maxPayload: 128 * 1024 })
  sockets.on('connection', (socket) => {
    commands.add(socket)
    socket.once('close', () => commands.delete(socket))
    let owner: Connection | undefined
    const timer = setTimeout(() => socket.close(1008, 'Authentication required'), 5_000)
    timer.unref()
    const receive = (data: Buffer, binary: boolean) => {
      let frame: Record<string, unknown>
      try {
        if (binary) throw new Error()
        frame = JSON.parse(data.toString())
      } catch {
        return socket.close(1008, 'Authentication required')
      }
      if (!owner) {
        if (frame.type !== 'auth' || typeof frame.token !== 'string')
          return socket.close(1008, 'Authentication required')
        owner = store.access.connectionForToken(frame.token)
        if (!owner) return socket.close(1008, 'Connection token rejected')
        timer.refresh()
        return
      }
      if (frame.type !== 'hello' || frame.role !== 'command')
        return socket.close(1008, 'Invalid hello')
      socket.off('message', receive)
      clearTimeout(timer)
      // A source CLI has no bundle hash, so every build is the server's build.
      const ready: ReadyFrame = {
        type: 'ready',
        server: { version: buildInfo.version, hash: '' },
        connection: { id: owner.id, name: owner.name },
      }
      socket.send(JSON.stringify(ready))
      service.serve(owner, createWebSocketStream(socket, { autoDestroy: true }))
    }
    socket.on('message', receive)
    socket.once('close', () => clearTimeout(timer))
  })
  await listening(server, endpoint)
  const token = store.access.issueConnectionToken(connection.id)
  // This machine is paired with the fixture's Canvas, as `canvas connect pair` would leave it.
  await saveConfig(
    { endpoint: { unix: endpoint }, token, connectionId: connection.id, name: connection.name },
    join(config, 'canvas', 'connect.json'),
  )
  t.after(async () => {
    automation[Symbol.dispose]()
    await service.closeAll()
    for (const socket of commands) socket.terminate()
    await new Promise<void>((resolve) => sockets.close(() => resolve()))
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await new Promise<void>((resolve) => herdrSocket.close(() => resolve()))
    await new Promise<void>((resolve) => herdrClientSocket.close(() => resolve()))
    await files.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  /**
   * The session each pane (or '' outside any) started last, as an agent keeps what `canvas
   * automation start` printed in its environment: later commands there name it, unless a command
   * names its own (`--session`, or CANVAS_AUTOMATION_SESSION in `env`, '' for none).
   */
  const kept = new Map<string, string>()
  /**
   * Runs `canvas …` in a pane (by default the origin's), or with `pane: null` outside any; `stop`
   * ends it as a person interrupting it would.
   */
  const canvas = async (
    args: string[],
    pane: string | null = 'origin-pane',
    env: NodeJS.ProcessEnv = {},
    stop?: AbortSignal,
  ) => {
    const place = pane ?? ''
    const automationCommand = args[0] === 'automation' && args[1] !== 'start'
    const keeps =
      automationCommand && !args.includes('--session') && !('CANVAS_AUTOMATION_SESSION' in env)
    const result = await run(
      args,
      pane,
      keeps && kept.has(place) ? { CANVAS_AUTOMATION_SESSION: kept.get(place), ...env } : env,
      stop,
    )
    if (args[0] === 'automation' && args[1] === 'start' && result.code === 0)
      kept.set(place, result.stdout.trim())
    return result
  }
  const run = (
    args: string[],
    pane: string | null,
    env: NodeJS.ProcessEnv,
    stop: AbortSignal | undefined,
  ) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, cliArgs(args), {
        cwd: work,
        ...(stop ? { signal: stop } : {}),
        env: {
          PATH: process.env.PATH,
          HOME: home,
          LANG: 'C.UTF-8',
          XDG_CONFIG_HOME: config,
          ...(pane === null ? {} : { HERDR_SOCKET_PATH: nativeSocket, HERDR_PANE_ID: pane }),
          ...env,
        },
      })
      let stdout = '',
        stderr = ''
      child.stdout.on('data', (data) => (stdout += data))
      child.stderr.on('data', (data) => (stderr += data))
      child.once('error', (error) => {
        if (!stop?.aborted) reject(error)
      })
      child.once('close', (code) => resolve({ code, stdout, stderr }))
    })
  return {
    root,
    work,
    connection,
    runtime,
    runtimeConnection,
    store,
    files,
    windows,
    automation,
    calls,
    slow,
    published,
    marks,
    follows,
    watch,
    /** A fake window's stable id, as `ls` prints it. */
    terminalId: (windowId: string) => store.directory.idOf(runtime.id, windowId)!,
    /** A new service over the same records, as after Canvas restarts. */
    restart: () => new AutomationService(automationOptions),
    canvas,
    /** Keeps an Asset of one small file, belonging where `association` says. */
    async addAsset(description: string, association?: { runtimeId: string; terminalId?: string }) {
      const bytes = Buffer.from(description)
      const { hash } = await files.receive(
        (async function* () {
          yield bytes
        })(),
        bytes.length,
      )
      return store.assets.create({
        provenance: association ? { kind: 'cli', connection: connection.name } : { kind: 'upload' },
        description,
        ...(association ? { association } : {}),
        files: [{ path: 'file.txt', hash }],
      })
    },
    /** Edits the connection's own CLI answers. */
    setCli(cli: Connection['cli']) {
      store.saveConnection({ ...store.get<Connection>('connection', connection.id)!, cli })
    },
  }
}
