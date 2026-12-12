// Test helpers: one machine's `canvas connect` for a connection, with no browser and no runtime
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
import { duplexPair, type Duplex } from 'node:stream'
import WebSocket, { createWebSocketStream, WebSocketServer } from 'ws'
import { AssetStore } from './assets.ts'
import { serveAssetRequest } from './asset-bridge.ts'
import { AutomationService, type AutomationOptions } from './automation.ts'
import { bridgeRefusal, cliSettingsOf } from './cli-permissions.ts'
import { OpenDownloadService } from './open-download.ts'
import type {
  RuntimeListing,
  RuntimeResource,
  TerminalControl,
  WindowResource,
} from './runtimes.ts'
import type { FollowListener, Following } from './source-follow.ts'
import { Store, type Connection, type Runtime, type RuntimeConnection } from './state.ts'
import { buildInfo } from './build-info.ts'
import { currentSequence } from './sequence.ts'
import { CONNECT_PATH, type ReadyFrame } from '../shared/connect.ts'
import { cliArgs } from '../cli/test-cli.ts'
import { saveConfig } from '../cli/config.ts'
import { testConnectionId, testRuntimeId } from './test-ids.ts'

const window = (id: string, name: string, more: string[] = []): WindowResource => ({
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
export async function bridgeFixture(t: TestContext) {
  // Herdr's discovery canonicalizes its sockets; so does the CLI before naming one, and the
  // server matches what the machine reports. All paths are canonical from the start.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'canvas-machine-')))
  const home = join(root, 'home'),
    work = join(root, 'work'),
    config = join(root, 'config')
  for (const directory of [home, work, join(config, 'herdr')])
    await mkdir(directory, { recursive: true })
  // Where herdr puts its socket by default, so a process outside any pane finds it too. Both
  // herdr sockets exist as Unix sockets: discovery outside a pane checks that they do.
  const nativeSocket = join(config, 'herdr', 'herdr.sock')
  const herdrSocket = createNetServer(() => {})
  const herdrClientSocket = createNetServer(() => {})
  await listening(herdrSocket, nativeSocket)
  await listening(herdrClientSocket, join(config, 'herdr', 'herdr-client.sock'))
  const connection: Connection = { id: testConnectionId(), name: 'Alpha', transport: 'local' }
  const store = new Store(join(root, 'canvas.db'))
  store.put('connection', connection)
  const runtime = store.createRuntime({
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
  const resources = async (): Promise<RuntimeResource> => {
    // As a runtime's: when the read began, before the windows were looked at.
    const readAt = Date.now(),
      readSequence = currentSequence()
    await slow.listing?.()
    return {
      id: runtime.id,
      runtime: runtime.runtime,
      name: runtime.name,
      status: 'online',
      readAt,
      readSequence,
      ...(watch.boot ? { bootId: watch.boot } : {}),
      spaces: [{ id: 'space', name: 'Space', windows: [...windows] }],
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
  const published: Array<{ windowId: string; message: object }> = []
  const marks: Array<{ windowId: string; label: string }> = []
  /**
   * The watches automation holds on connections, as `followResources` would give them; while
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
  const automationOptions = {
    store,
    resources,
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
      publish: async (_connectionId, windowId, message) =>
        void published.push({ windowId, message }),
      announce: () => {},
    },
    recordings: { mark: (_connectionId, windowId, label) => void marks.push({ windowId, label }) },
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
    resources,
    recipient: async () => undefined,
    assets: (owner, runtimeId, window, header, socket) =>
      serveAssetRequest({ store, files, connection: owner, runtimeId, window }, header, socket),
    automation: (target, window, header, socket) =>
      automation.serve(target, window, header, socket),
    refusal: (target, kind) => bridgeRefusal(cliSettingsOf(store, target), kind),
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
        owner = store.connectionForToken(frame.token)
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
  const token = store.issueConnectionToken(connection.id)
  // This machine is paired with the fixture's Canvas, as `canvas connect pair` would leave it.
  await saveConfig(
    { endpoint: { unix: endpoint }, token, connectionId: connection.id, name: connection.name },
    join(config, 'canvas', 'connect.json'),
  )
  /** The other end of a command socket served in this process, for tests that need no CLI. */
  const served = new Set<Duplex>()
  const serve = (target: Connection = connection): Duplex => {
    const [client, host] = duplexPair()
    served.add(client)
    served.add(host)
    client.once('close', () => served.delete(client))
    host.once('close', () => served.delete(host))
    service.serve(target, host)
    return client
  }
  t.after(async () => {
    automation[Symbol.dispose]()
    await service.closeAll()
    for (const socket of commands) socket.terminate()
    await new Promise<void>((resolve) => sockets.close(() => resolve()))
    await new Promise<void>((resolve) => server.close(() => resolve()))
    for (const socket of served) socket.destroy()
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
    /** The command socket the machine's server answers, served in this process. */
    serve,
    /** A fake window's stable id, as `ls` prints it. */
    terminalId: (windowId: string) => store.automation.terminalId(runtime.id, windowId, undefined),
    /** A new service over the same records, as after Canvas restarts. */
    restart: () => new AutomationService(automationOptions),
    canvas,
    /** Keeps an Asset of one small file, belonging where `association` says. */
    async addAsset(description: string, association?: { runtimeId: string; windowId?: string }) {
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
      store.put('connection', { ...store.get<Connection>('connection', connection.id)!, cli })
    },
  }
}
