// `canvas connect`: pairing this machine with one Canvas instance, keeping that connection open,
// and serving what the server asks of the machine.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { createConnection, type Socket } from 'node:net'
import type { Server } from 'node:http'
import { arch, homedir, hostname, platform } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { spawn } from 'node:child_process'
import type { Duplex } from 'node:stream'
import WebSocket, { createWebSocketStream } from 'ws'
import {
  CONNECT_PATH,
  type Build,
  type ClientFrame,
  type HelloFrame,
  type MachineRequest,
  type OpenFrame,
  type ReadyFrame,
  type ServerFrame,
  type StreamRequest,
} from '../shared/connect.ts'
import { buildInfo } from '../server/build-info.ts'
import { readConfig, saveConfig, type ConnectConfig, type ConnectEndpoint } from './config.ts'
import { localCoreSocket } from '../server/core/endpoint.ts'
import { localHerdrSockets } from '../server/herdr/api.ts'
import { readFileTo, regularFiles } from './internal/files.ts'
import { removeInboxFiles, writeInboxFile } from './internal/inbox.ts'
import { Refusal } from './internal/refusal.ts'
import { install, payloadRoot } from './internal/install.ts'
import { CanvasError, UsageError } from './terminal.ts'
import { isLoopbackHost } from '../shared/loopback.ts'
import { isSocketPath } from '../shared/socket-path.ts'
import { quoteSegment, serveStatic } from './static-server.ts'

/** The pairing URL the Connections page gives: the instance's address and this Connection's token. */
function parsePairUrl(value: string): { endpoint: ConnectEndpoint; token: string } {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new UsageError('Use the Canvas connection URL')
  }
  const token = url.searchParams.get('token') ?? ''
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    url.searchParams.size !== 1 ||
    !/^[A-Za-z0-9_-]{32,128}$/u.test(token)
  )
    throw new UsageError('Use the complete Canvas connection URL')
  url.search = ''
  return { endpoint: { url: url.href.replace(/\/$/u, '') }, token }
}

/** `canvas connect pair <url>`: one claim, one saved configuration, no running process. */
export async function pairCanvas(url: string, options: { replace?: boolean } = {}) {
  const { endpoint, token } = parsePairUrl(url)
  const base = 'url' in endpoint ? endpoint.url : undefined
  if (!base) throw new UsageError('Pair with a Canvas URL')
  const response = await fetch(`${base}${CONNECT_PATH}/pair`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: '{}',
  })
  if (!response.ok) throw new CanvasError('Canvas rejected this connection token')
  const paired = (await response.json()) as { connectionId?: unknown; name?: unknown }
  if (typeof paired.connectionId !== 'string' || typeof paired.name !== 'string')
    throw new CanvasError('Canvas returned an invalid pairing response')
  const existing = await readConfig().catch(() => undefined)
  if (existing && existing.connectionId !== paired.connectionId && !options.replace)
    throw new CanvasError(
      `This machine is connected to another Canvas instance (${existing.name}); pass --replace to move it`,
    )
  const config: ConnectConfig = {
    endpoint,
    token,
    connectionId: paired.connectionId,
    name: paired.name,
  }
  await saveConfig(config)
  return config
}

/** The build this process runs, as the server compares it: a source checkout has none. */
export async function ownBuild(): Promise<Build> {
  const entry = process.argv[1] ?? ''
  if (!entry.endsWith('.mjs') && !entry.endsWith('.js'))
    return { version: buildInfo.version, hash: '' }
  try {
    const hash = createHash('sha256')
      .update(await readFile(entry))
      .digest('hex')
    return { version: buildInfo.version, hash }
  } catch {
    return { version: buildInfo.version, hash: '' }
  }
}

function dial(endpoint: ConnectEndpoint): WebSocket {
  if ('unix' in endpoint)
    return new WebSocket(`ws://localhost${CONNECT_PATH}`, {
      createConnection: () => createConnection(endpoint.unix),
    })
  const base = endpoint.url.replace(/\/$/u, '')
  return new WebSocket(`${base.replace(/^http/u, 'ws')}${CONNECT_PATH}`)
}

/** Frames that arrived after the handshake's answer, kept in order for whoever takes over. */
class Frames {
  private queue: ServerFrame[] = []
  private consumer?: (frame: ServerFrame) => void
  push(frame: ServerFrame) {
    if (this.consumer) this.consumer(frame)
    else this.queue.push(frame)
  }
  /** The next owner of the socket; whatever arrived meanwhile is replayed to it first. */
  consume(consumer: (frame: ServerFrame) => void) {
    this.consumer = consumer
    for (const frame of this.queue.splice(0)) consumer(frame)
  }
}

type Handshake = { ready: ReadyFrame; frames: Frames } | { upgrade: Build; frames: Frames }

/** Auth and hello, then the server's answer: ready, or the build this machine should run instead. */
/** The server refused this machine for good: a retry cannot help, so the launcher ends. */
class Refused extends CanvasError {}

function handshake(socket: WebSocket, config: ConnectConfig, role: HelloFrame['role']) {
  const frames = new Frames()
  return new Promise<Handshake>((resolve, reject) => {
    let answered = false
    const fail = (error: Error) => {
      if (answered) return
      answered = true
      socket.off('message', receive)
      socket.off('close', closed)
      reject(error)
    }
    const closed = (code: number, reason: Buffer) => {
      const text = reason.toString()
      fail(
        code === 1008
          ? new Refused(`Canvas rejected this connection: ${text || 'pair it again'}`)
          : new CanvasError(`Canvas connection closed (${code || 'no answer'})`),
      )
    }
    const receive = (data: Buffer, binary: boolean) => {
      let frame: ServerFrame
      try {
        if (binary) throw new Error()
        frame = JSON.parse(data.toString())
      } catch {
        return
      }
      if (!answered) {
        if (frame.type === 'ready' || frame.type === 'upgrade') {
          answered = true
          socket.off('close', closed)
          // A command socket's stream takes over the socket itself; other roles keep this listener
          // as the one dispatcher until their consumer arrives.
          if (frame.type === 'ready' && role === 'command') socket.off('message', receive)
          resolve(
            frame.type === 'ready' ? { ready: frame, frames } : { upgrade: frame.server, frames },
          )
          return
        }
        return
      }
      frames.push(frame)
    }
    socket.on('message', receive)
    socket.once('close', closed)
    socket.once('error', fail)
    socket.once('open', () => {
      void (async () => {
        send(socket, { type: 'auth', token: config.token })
        send(socket, {
          type: 'hello',
          role,
          build: await build(),
          machine: { name: hostname(), platform: platform(), arch: arch() },
        })
      })().catch(fail)
    })
  })
}

let buildPromise: Promise<Build> | undefined
const build = () => (buildPromise ??= ownBuild())

function send(socket: WebSocket, frame: ClientFrame) {
  if (socket.readyState !== WebSocket.OPEN) throw new CanvasError('Canvas connection closed')
  socket.send(JSON.stringify(frame))
}

/** The server streams its CLI to a machine that runs another build; the machine becomes that build. */
async function fetchBuild(socket: WebSocket, config: ConnectConfig, server: Build, frames: Frames) {
  const opened = new Promise<OpenFrame>((resolve, reject) => {
    socket.once('close', () => reject(new CanvasError('Canvas connection closed')))
    frames.consume((frame) => {
      if (frame.type === 'open') resolve(frame)
    })
  })
  const { id, stream } = await opened
  if (stream.kind !== 'bundle') throw new CanvasError('Invalid Canvas CLI response')
  const payload = await collectBundle(dial(config.endpoint), config, id)
  if (createHash('sha256').update(payload).digest('hex') !== server.hash)
    throw new CanvasError('Canvas sent a damaged CLI')
  const incoming = await stageIncoming(payload)
  const { payload: installed } = await install(server.hash, process.execPath, incoming)
  return installed
}

/** Stages a downloaded build as the bootstrap does: a private incoming directory holding canvas.mjs. */
async function stageIncoming(bytes: Buffer) {
  const root = payloadRoot()
  await mkdir(root, { recursive: true, mode: 0o700 })
  const directory = await mkdtemp(join(root, '.incoming.'))
  const path = join(directory, 'canvas.mjs')
  await writeFile(path, bytes, { mode: 0o600 })
  return path
}

/** Dial the stream socket for `id` and read the server's CLI bundle from it. */
function collectBundle(socket: WebSocket, config: ConnectConfig, id: string) {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    socket.once('open', () => {
      send(socket, { type: 'auth', token: config.token })
      send(socket, { type: 'stream', id })
    })
    socket.on('message', (data: Buffer, binary: boolean) => {
      if (!binary) return
      total += data.length
      if (total > 64 * 1024 * 1024) {
        socket.terminate()
        reject(new CanvasError('Canvas sent an oversized CLI'))
        return
      }
      chunks.push(data)
    })
    socket.once('close', () => resolve(Buffer.concat(chunks)))
    socket.once('error', () => reject(new CanvasError('Canvas connection closed')))
  })
}

async function replaceSelf(
  socket: WebSocket,
  config: ConnectConfig,
  server: Build,
  frames: Frames,
): Promise<number> {
  const payload = await fetchBuild(socket, config, server, frames)
  socket.close()
  const child = spawn(process.execPath, [payload, ...process.argv.slice(2)], {
    stdio: 'inherit',
  })
  return new Promise<number>((resolve) => {
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)))
    child.once('error', () => resolve(1))
  })
}

async function requiredConfig(): Promise<ConnectConfig> {
  const config = await readConfig()
  if (!config)
    throw new CanvasError(
      'This machine is not connected to Canvas; run `canvas connect pair <url>`',
    )
  return config
}

/** Opens a socket that carries one short command, once the server accepted it. */
export async function commandConnection(config?: ConnectConfig): Promise<Duplex> {
  const current = config ?? (await requiredConfig())
  const socket = dial(current.endpoint)
  const answer = await handshake(socket, current, 'command')
  if ('upgrade' in answer) {
    const code = await replaceSelf(socket, current, answer.upgrade, answer.frames).catch(
      (error: unknown) => {
        // The socket is this process's only other work; nothing may wait on it now.
        socket.terminate()
        throw error
      },
    )
    process.exit(code)
  }
  return createWebSocketStream(socket, { autoDestroy: true })
}

/** `canvas connect`: keep this machine's connection open until interrupted. */
export async function runForeground(config?: ConnectConfig): Promise<never> {
  const current = config ?? (await requiredConfig())
  let delay = 500
  for (;;) {
    const socket = dial(current.endpoint)
    try {
      const answer = await handshake(socket, current, 'foreground')
      if ('upgrade' in answer) {
        const code = await replaceSelf(socket, current, answer.upgrade, answer.frames)
        process.exit(code)
      }
      process.stderr.write(`canvas: connected to ${answer.ready.connection.name}\n`)
      delay = 500
      await serve(socket, current, answer.frames)
    } catch (error) {
      // The failed socket is this attempt's alone; the next attempt dials a new one.
      socket.terminate()
      if (error instanceof Refused) {
        process.stderr.write(`canvas: ${error.message}\n`)
        process.exit(1)
      }
      process.stderr.write(`canvas: ${(error as Error).message}; retrying\n`)
    }
    await new Promise((resolve) => setTimeout(resolve, delay))
    delay = Math.min(delay * 2, 30_000)
  }
}

/** What a foreground socket is asked, until it closes. */
function serve(socket: WebSocket, config: ConnectConfig, frames: Frames) {
  return new Promise<void>((resolve) => {
    frames.consume((frame) => {
      if (frame.type === 'open') void openStream(frame, config)
      else if (frame.type === 'run') void runOperation(socket, frame)
    })
    socket.once('close', resolve)
    socket.once('error', () => resolve())
  })
}

async function runOperation(socket: WebSocket, frame: ServerFrame & { type: 'run' }) {
  let value: unknown
  try {
    value = await operate(frame.request)
    send(socket, { type: 'result', id: frame.id, ok: true, value })
  } catch (error) {
    try {
      send(socket, { type: 'result', id: frame.id, ok: false, error: message(error) })
    } catch {}
  }
}

const message = (error: unknown) =>
  error instanceof Error ? error.message.split('\n')[0]! : 'Canvas operation failed'

/** Static previews this machine serves for Canvas, by the id it named them. */
const previews = new Map<string, Server>()

async function startPreview(file: string) {
  if (previews.size >= 32) throw new CanvasError('Too many previews are open')
  // A scanned path may name this machine's home, as file reads do.
  const path = file.startsWith('~/') ? join(homedir(), file.slice(2)) : file
  const target = await realpath(path).catch(() => '')
  const info = target ? await stat(target).catch(() => undefined) : undefined
  if (!info?.isFile()) throw new CanvasError('Not a file')
  const server = await serveStatic(dirname(target), 0)
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new CanvasError('Preview did not start')
  }
  const id = randomUUID()
  previews.set(id, server)
  return { id, port: address.port, path: '/' + quoteSegment(basename(target)) }
}

function stopPreview(id: string) {
  const server = previews.get(id)
  if (!server) return { stopped: false }
  previews.delete(id)
  server.close()
  server.closeAllConnections()
  return { stopped: true }
}

function operate(request: MachineRequest): Promise<unknown> {
  switch (request.operation) {
    case 'discover-runtime': {
      const location = { herdrSocket: request.socket, herdrSession: request.session }
      return request.runtime === 'hc'
        ? localCoreSocket(location).then((socket) => ({ socket }))
        : localHerdrSockets(location)
    }
    case 'check-files':
      return regularFiles(request.candidates)
    case 'inbox-remove':
      return removeInboxFiles(request.paths)
    case 'preview-start':
      return startPreview(request.file)
    case 'preview-stop':
      return Promise.resolve(stopPreview(request.id))
    default:
      throw new CanvasError('Unknown Canvas operation')
  }
}

/** The machine side of one stream: dial it back, then connect, read, write or send what was asked. */
async function openStream(frame: OpenFrame, config: ConnectConfig) {
  const socket = dial(config.endpoint)
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve())
      socket.once('close', () => reject(new CanvasError('Canvas connection closed')))
      socket.once('error', () => reject(new CanvasError('Canvas connection closed')))
    })
    // A stream socket proves its identity first, then names the stream it carries.
    send(socket, { type: 'auth', token: config.token })
    send(socket, { type: 'stream', id: frame.id })
    const stream = createWebSocketStream(socket, { autoDestroy: true })
    await serveStream(stream, frame.stream)
  } catch {
    socket.terminate()
  }
}

/**
 * The first `size` bytes of a duplex, then nothing more: the reader stops on the declared length
 * instead of an end a WebSocket cannot send, leaving the stream open for the answer.
 */
function exactBytes(stream: Duplex, size: number): AsyncIterable<Uint8Array> {
  return {
    [Symbol.asyncIterator]() {
      let remaining = size
      const queue: Buffer[] = []
      let finished = false
      let failure: Error | undefined
      let notify: (() => void) | undefined
      const wake = () => {
        notify?.()
        notify = undefined
      }
      stream.on('data', (chunk: Buffer) => {
        if (remaining === 0) return
        if (chunk.length > remaining) failure = new Refusal('Excess upload bytes')
        remaining -= Math.min(chunk.length, remaining)
        queue.push(chunk)
        if (remaining === 0) stream.pause()
        wake()
      })
      stream.once('end', () => {
        finished = true
        wake()
      })
      stream.once('error', (error) => {
        failure = error
        finished = true
        wake()
      })
      return {
        async next() {
          for (;;) {
            const chunk = queue.shift()
            if (chunk) return { value: chunk, done: false }
            if (failure) throw failure
            // The declared length is the end: nothing more is waited for.
            if (finished || remaining === 0) return { value: undefined, done: true }
            await new Promise<void>((resolve) => (notify = resolve))
          }
        },
      }
    },
  }
}

async function serveStream(stream: Duplex, request: StreamRequest) {
  try {
    switch (request.kind) {
      case 'socket':
        return await pipeToSocket(stream, socketPath(request.path))
      case 'url':
        if (!isLoopbackHost(request.host))
          throw new CanvasError('Only loopback previews are served')
        return await pipeToSocket(stream, { host: request.host, port: request.port })
      case 'file':
        await readFileTo(request.path, stream)
        // The reader knows the length and treats the end as its only completion signal.
        return stream.end()
      case 'inbox': {
        const path = await writeInboxFile(
          request.name,
          request.size,
          exactBytes(stream, request.size),
        )
        stream.end(JSON.stringify({ path }) + '\n')
        return
      }
      case 'bundle':
        throw new CanvasError('Canvas sent its CLI unsolicited')
    }
  } catch (error) {
    if (!stream.destroyed) stream.end(JSON.stringify({ error: message(error) }) + '\n')
    else throw error
  }
}

/** Unix sockets and Windows named pipes, both as a path Node.js connects to. */
function socketPath(path: string): string {
  if (isSocketPath(path)) return path
  throw new CanvasError('Invalid runtime socket path')
}

function pipeToSocket(stream: Duplex, target: string | { host: string; port: number }) {
  const socket: Socket =
    typeof target === 'string'
      ? createConnection(target)
      : createConnection({ host: target.host, port: target.port })
  stream.on('error', () => socket.destroy())
  socket.on('error', () => stream.destroy())
  socket.pipe(stream)
  stream.pipe(socket)
  const close = () => {
    socket.destroy()
    stream.destroy()
  }
  socket.once('close', close)
  stream.once('close', close)
  return new Promise<void>((resolve) => socket.once('close', () => resolve()))
}

const connectHelp = `Usage: canvas connect [pair <url> [--replace]]

  pair <url>  Pair this machine with a Canvas instance, using the URL its Connections page gives.
  (no args)   Keep this machine connected to Canvas; Ctrl+C ends the foreground session.
`

/** `canvas connect [pair <url> [--replace]]`, the entry `canvas` calls. */
export async function connectCommand(args: string[]): Promise<number> {
  if (args[0] === '--help' || args[0] === '-h') {
    process.stdout.write(connectHelp)
    return 0
  }
  if (args[0] === 'pair') {
    const url = args[1]
    if (!url) throw new UsageError('Give the connection URL: canvas connect pair <url>')
    const unknown = args.slice(2).filter((arg) => arg !== '--replace')
    if (unknown.length) throw new UsageError(`Unknown option ${unknown[0]}`)
    const config = await pairCanvas(url, { replace: args.includes('--replace') })
    process.stdout.write(`canvas: connected to ${config.name}\n`)
    process.stdout.write('Run `canvas connect` to keep this machine available to Canvas.\n')
    return 0
  }
  if (args.length) throw new UsageError(`Unknown connect command ${args[0]}`)
  return await runForeground()
}
