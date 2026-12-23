// Sockets to Canvas: dialling one, and proving on it which machine and build this is.
import { hash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { arch, hostname, platform } from 'node:os'
import WebSocket from 'ws'
import {
  CONNECT_PATH,
  type Build,
  type ClientFrame,
  type HelloFrame,
  type ReadyFrame,
  type ServerFrame,
} from '../../shared/connect.ts'
import { buildInfo } from '../../server/build-info.ts'
import type { ConnectConfig, ConnectEndpoint } from '../config.ts'
import { CanvasError } from '../errors.ts'

/** The build this process runs, as the server compares it: a source checkout has none. */
export async function ownBuild(): Promise<Build> {
  const entry = process.argv[1] ?? ''
  if (!entry.endsWith('.mjs') && !entry.endsWith('.js'))
    return { version: buildInfo.version, hash: '' }
  try {
    return { version: buildInfo.version, hash: hash('sha256', await readFile(entry)) }
  } catch {
    return { version: buildInfo.version, hash: '' }
  }
}

let buildPromise: Promise<Build> | undefined
/** The same, read once: replacing the installed file does not change what runs. */
export const build = () => (buildPromise ??= ownBuild())

/** How long Canvas may take to answer a socket this machine dials. */
const ANSWER_MS = 15_000

export const unreachable = () =>
  new CanvasError('cannot reach Canvas; check that the server is running')

export function dial(endpoint: ConnectEndpoint): WebSocket {
  if ('unix' in endpoint)
    return new WebSocket(`ws://localhost${CONNECT_PATH}`, {
      createConnection: () => createConnection(endpoint.unix),
    })
  const base = endpoint.url.replace(/\/$/u, '')
  return new WebSocket(`${base.replace(/^http/u, 'ws')}${CONNECT_PATH}`)
}

export function send(socket: WebSocket, frame: ClientFrame) {
  if (socket.readyState !== WebSocket.OPEN) throw new CanvasError('Canvas connection closed')
  socket.send(JSON.stringify(frame))
}

/** Dials the stream `id` the server asked for: this machine's identity first, then which stream it is. */
export async function dialStream(config: ConnectConfig, id: string): Promise<WebSocket> {
  const socket = dial(config.endpoint)
  using _ = setTimeout(() => socket.terminate(), ANSWER_MS)
  await new Promise<void>((resolve, reject) => {
    const closed = () => reject(new CanvasError('Canvas connection closed'))
    socket.once('open', () => resolve())
    socket.once('close', closed)
    socket.once('error', closed)
  })
  send(socket, { type: 'auth', token: config.token })
  send(socket, { type: 'stream', id })
  return socket
}

/** Frames that arrived after the handshake's answer, kept in order for whoever takes over. */
export class Frames {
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

/** The server refused this machine for good: a retry cannot help, so the launcher ends. */
export class Refused extends CanvasError {}

/** Auth and hello, then the server's answer: ready, or the build this machine should run instead. */
export function handshake(socket: WebSocket, config: ConnectConfig, role: HelloFrame['role']) {
  const frames = new Frames()
  return new Promise<Handshake>((resolve, reject) => {
    let answered = false
    const fail = (error: Error) => {
      if (answered) return
      answered = true
      clearTimeout(timer)
      socket.off('message', receive)
      socket.off('close', closed)
      reject(error)
    }
    const timer = setTimeout(() => {
      fail(new CanvasError('Canvas did not answer in time'))
      socket.terminate()
    }, ANSWER_MS)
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
      if (answered) return frames.push(frame)
      if (frame.type !== 'ready' && frame.type !== 'upgrade') return
      answered = true
      clearTimeout(timer)
      socket.off('close', closed)
      // A command socket's stream takes over the socket itself; other roles keep this listener
      // as the one dispatcher until their consumer arrives.
      if (frame.type === 'ready' && role === 'command') socket.off('message', receive)
      resolve(frame.type === 'ready' ? { ready: frame, frames } : { upgrade: frame.server, frames })
    }
    socket.on('message', receive)
    socket.once('close', closed)
    socket.once('error', () => fail(unreachable()))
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
