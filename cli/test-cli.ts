// Test helpers: the CLI as a terminal runs it, and the machine endpoint it works with.
import type { TestContext } from 'node:test'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import type { Duplex } from 'node:stream'
import { createWebSocketStream, WebSocket, WebSocketServer } from 'ws'
import { CONNECT_PATH, type ReadyFrame } from '../shared/connect.ts'
import { buildInfo } from '../server/build-info.ts'
import { saveConfig, type ConnectConfig } from './config.ts'

/** The CLI entry a test spawns. */
export const cliEntry = join(import.meta.dirname, 'main.ts')

/** Node.js arguments for a CLI invocation, optionally with test-only startup code. */
export const cliArgs = (args: string[], hooks?: string) => [
  ...(hooks ? ['--import', 'data:text/javascript,' + encodeURIComponent(hooks)] : []),
  cliEntry,
  ...args,
]

/**
 * A preload for one CLI run, as a test changes what a person cannot: shorter open timeouts, or a
 * terminal on stdout and stderr.
 */
function cliHooks({ timeouts, tty }: RunOptions) {
  if (!timeouts && !tty) return
  return `${
    timeouts
      ? `const { openTimeouts } = await import(${JSON.stringify(import.meta.resolve('./open.ts'))})
openTimeouts.start = openTimeouts.reference = ${timeouts.start * 1000}
openTimeouts.idle = ${timeouts.idle * 1000}`
      : ''
  }
${
  tty
    ? "for (const stream of [process.stdout, process.stderr]) Object.defineProperty(stream, 'isTTY', { value: true })"
    : ''
}
`
}

export async function runNode(args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) {
  const child = spawn(process.execPath, args, options)
  let stdout = '',
    stderr = ''
  child.stdout.setEncoding('utf8').on('data', (data) => (stdout += data))
  child.stderr.setEncoding('utf8').on('data', (data) => (stderr += data))
  await once(child, 'close')
  return { code: child.exitCode, stdout, stderr }
}

interface RunOptions {
  /** More environment for this run; it overrides the connection's own. */
  env?: NodeJS.ProcessEnv
  /** The herdr pane this process runs in, or null outside any (a daemon, a tmux-like session). */
  pane?: string | null
  cwd?: string
  timeouts?: { start: number; idle: number }
  tty?: boolean
}

/**
 * One machine's `canvas connect` endpoint, as every CLI command reaches it: a real `/api/connect`
 * WebSocket over a Unix socket, answering auth and hello with this server's build, then handing
 * each command socket over in order. The CLI runs against a saved configuration, as a paired
 * machine's does.
 */
export async function machineEndpoint(t: TestContext) {
  // Herdr and the CLI canonicalize socket paths; keep every fixture path canonical from the start.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'canvas-cli-')))
  const home = join(root, 'home'),
    work = join(root, 'work'),
    configDirectory = join(root, 'config')
  for (const directory of [home, work, configDirectory]) await mkdir(directory, { recursive: true })
  const nativeSocket = join(root, 'herdr.sock')
  const endpoint = join(root, 'connect.sock')
  const token = randomBytes(32).toString('base64url')
  const connection = { id: 'cnx_fixture', name: 'Fixture' }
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
  server.listen(endpoint)
  await once(server, 'listening')
  const config: ConnectConfig = {
    endpoint: { unix: endpoint },
    token,
    connectionId: connection.id,
    name: connection.name,
  }
  const configFile = join(configDirectory, 'canvas', 'connect.json')
  await saveConfig(config, configFile)
  const run = (args: string[], runOptions: RunOptions = {}) => {
    const pane = runOptions.pane === undefined ? 'w1:p1' : runOptions.pane
    return runNode(cliArgs(args, cliHooks(runOptions)), {
      cwd: runOptions.cwd ?? work,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        LANG: 'C.UTF-8',
        XDG_CONFIG_HOME: configDirectory,
        ...(pane === null ? {} : { HERDR_SOCKET_PATH: nativeSocket, HERDR_PANE_ID: pane }),
        ...runOptions.env,
      },
    })
  }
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
    await server[Symbol.asyncDispose]()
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
    nativeSocket,
    run,
    next,
    onCommand,
    /** How many command sockets this endpoint accepted. */
    accepted: () => accepted,
  }
}
