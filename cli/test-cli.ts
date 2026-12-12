// Test helpers: the CLI as a terminal runs it, and the machine endpoint it works with.
import type { TestContext } from 'node:test'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import type { Duplex } from 'node:stream'
import { createWebSocketStream, WebSocket, WebSocketServer } from 'ws'
import { CONNECT_PATH, type ReadyFrame } from '../shared/connect.ts'
import { buildInfo } from '../server/build-info.ts'
import { saveConfig, type ConnectConfig } from './config.ts'

/** The CLI entry a test spawns. */
export const cliEntry = fileURLToPath(new URL('./main.ts', import.meta.url))
export const cliLoader = fileURLToPath(
  new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url),
)

/** Node.js arguments that run `canvas <args>`, with an optional preload that changes the CLI. */
export const cliArgs = (args: string[], hooks?: string) => [
  '--import',
  cliLoader,
  ...(hooks ? ['--import', hooks] : []),
  cliEntry,
  ...args,
]

/**
 * A preload for one CLI run, as a test changes what a person cannot: shorter open timeouts, or a
 * terminal on stderr.
 */
export function cliHooks(options: { timeouts?: { start: number; idle: number }; tty?: boolean }) {
  const { timeouts, tty } = options
  return `${timeouts ? `const { openTimeouts } = await import(${JSON.stringify(new URL('./open.ts', import.meta.url).href)})
openTimeouts.start = openTimeouts.reference = ${timeouts.start * 1000}
openTimeouts.idle = ${timeouts.idle * 1000}` : ''}
${tty ? "Object.defineProperty(process.stderr, 'isTTY', { value: true })" : ''}
`
}

export interface CliRun {
  code: number | null
  stdout: string
  stderr: string
}

export interface RunOptions {
  /** More environment for this run; it overrides the connection's own. */
  env?: NodeJS.ProcessEnv
  /** The herdr pane this process runs in, or null outside any (a daemon, a tmux-like session). */
  pane?: string | null
  cwd?: string
  stop?: AbortSignal
  timeouts?: { start: number; idle: number }
  tty?: boolean
}

/** Waits for a server's socket to be listenable. */
const listening = (server: ReturnType<typeof createHttpServer>, path: string) =>
  new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => {
      server.off('error', reject)
      resolve()
    })
  })

/**
 * One machine's `canvas connect` endpoint, as every CLI command reaches it: a real `/api/connect`
 * WebSocket over a Unix socket, answering auth and hello with this server's build, then handing
 * each command socket over in order. The CLI runs against a saved configuration, as a paired
 * machine's does.
 */
export async function machineEndpoint(
  t: TestContext,
  options: { connection?: { id: string; name: string } } = {},
) {
  // Herdr and the CLI canonicalize socket paths; keep every fixture path canonical from the start.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'canvas-cli-')))
  const home = join(root, 'home'),
    work = join(root, 'work'),
    configDirectory = join(root, 'config')
  for (const directory of [home, work, configDirectory])
    await mkdir(directory, { recursive: true })
  const nativeSocket = join(root, 'herdr.sock')
  const endpoint = join(root, 'connect.sock')
  const token = randomBytes(32).toString('base64url')
  const connection = options.connection ?? { id: 'cnx_fixture', name: 'Fixture' }
  let handler: ((stream: Duplex) => void) | undefined
  const queued: Duplex[] = []
  const waiting: Array<(stream: Duplex) => void> = []
  const commands = new Set<WebSocket>()
  let accepted = 0
  const accept = (stream: Duplex) => {
    accepted++
    const next = handler ?? waiting.shift()
    if (next) next(stream)
    else queued.push(stream)
  }
  const server = createHttpServer((_request, response) => response.writeHead(404).end())
  const sockets = new WebSocketServer({ server, path: CONNECT_PATH, maxPayload: 64 * 1024 * 1024 })
  sockets.on('connection', (socket) => {
    commands.add(socket)
    socket.once('close', () => commands.delete(socket))
    let authenticated = false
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
      if (!authenticated) {
        if (frame.type !== 'auth' || frame.token !== token)
          return socket.close(1008, 'Connection token rejected')
        authenticated = true
        timer.refresh()
        return
      }
      if (frame.type !== 'hello' || frame.role !== 'command')
        return socket.close(1008, 'Invalid hello')
      socket.off('message', receive)
      clearTimeout(timer)
      const ready: ReadyFrame = {
        type: 'ready',
        server: { version: buildInfo.version, hash: '' },
        connection,
      }
      socket.send(JSON.stringify(ready))
      accept(createWebSocketStream(socket, { autoDestroy: true }))
    }
    socket.on('message', receive)
    socket.once('close', () => clearTimeout(timer))
  })
  await listening(server, endpoint)
  const config: ConnectConfig = {
    endpoint: { unix: endpoint },
    token,
    connectionId: connection.id,
    name: connection.name,
  }
  const configFile = join(configDirectory, 'canvas', 'connect.json')
  await saveConfig(config, configFile)
  let runs = 0
  const run = (args: string[], runOptions: RunOptions = {}) =>
    new Promise<CliRun>((resolve, reject) => {
      const hooks =
        runOptions.timeouts || runOptions.tty
          ? join(root, `hooks-${++runs}.mjs`)
          : undefined
      const start = async () => {
        if (hooks)
          await writeFile(
            hooks,
            cliHooks({
              ...(runOptions.timeouts ? { timeouts: runOptions.timeouts } : {}),
              tty: !!runOptions.tty,
            }),
          )
        const pane = runOptions.pane === undefined ? 'w1:p1' : runOptions.pane
        const child = spawn(process.execPath, cliArgs(args, hooks), {
          cwd: runOptions.cwd ?? work,
          ...(runOptions.stop ? { signal: runOptions.stop } : {}),
          env: {
            PATH: process.env.PATH,
            HOME: home,
            LANG: 'C.UTF-8',
            XDG_CONFIG_HOME: configDirectory,
            ...(pane === null ? {} : { HERDR_SOCKET_PATH: nativeSocket, HERDR_PANE_ID: pane }),
            ...runOptions.env,
          },
        })
        let stdout = '',
          stderr = ''
        child.stdout.on('data', (data) => (stdout += data))
        child.stderr.on('data', (data) => (stderr += data))
        child.once('error', (error) => {
          if (!runOptions.stop?.aborted) reject(error)
        })
        child.once('close', (code) => resolve({ code, stdout, stderr }))
      }
      void start().catch(reject)
    })
  /** The next command socket of this endpoint, after its handshake. */
  const next = () =>
    new Promise<Duplex>((resolve) => {
      const stream = queued.shift()
      if (stream) resolve(stream)
      else waiting.push(resolve)
    })
  /** Answers every command socket from now on, and any already waiting. */
  const onCommand = (answer: (stream: Duplex) => void) => {
    handler = answer
    for (const stream of queued.splice(0)) answer(stream)
  }
  t.after(async () => {
    for (const socket of commands) socket.terminate()
    await new Promise<void>((resolve) => sockets.close(() => resolve()))
    await new Promise<void>((resolve) => server.close(() => resolve()))
    for (const stream of queued) stream.destroy()
    await rm(root, { recursive: true, force: true })
  })
  return {
    root,
    home,
    work,
    configDirectory,
    config,
    configFile,
    endpoint,
    token,
    nativeSocket,
    run,
    next,
    onCommand,
    /** How many command sockets this endpoint accepted. */
    accepted: () => accepted,
  }
}
