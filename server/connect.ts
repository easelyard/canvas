// Machine connections: the foreground socket of each Connection, and what is opened through it.
//
// Every request names a Connection. Short commands never register here; only the foreground
// `canvas connect` does, and it is the one that can answer server-initiated work. A stream is a
// WebSocket the machine dials back for that stream alone; the control socket carries JSON only.
import type { Duplex } from 'node:stream'
import { randomUUID } from 'node:crypto'
import WebSocket, { createWebSocketStream } from 'ws'
import { Events } from './channels.ts'
import { CONNECTION_REPLACED, HEARTBEAT_MS } from '../shared/connect.ts'
import type {
  MachineRequest,
  OpenFrame,
  ResultFrame,
  RunFrame,
  StreamRequest,
} from '../shared/connect.ts'

/** The machine has no foreground connection to ask. */
export class ConnectionOffline extends Error {
  constructor() {
    super('Connection offline')
  }
}

/** A frame sent to a machine whose answer is still due. */
interface Pending<T> {
  connectionId: string
  /** The socket the frame was sent on; the wait ends when that socket does. */
  socket: WebSocket
  resolve(value: T): void
  reject(error: Error): void
}

interface RequestOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

type Foreground = { socket: WebSocket; alive: boolean }

/** How long the machine may take to answer each frame. */
const LIMITS = {
  open: { ms: 15_000, message: 'Connection stream timed out' },
  run: { ms: 60_000, message: 'Connection request timed out' },
}

export class ConnectService {
  /** Emitted when a connection's foreground machine link comes online or drops. */
  readonly statusChanges = new Events<{ connectionId: string; online: boolean }>()
  private readonly foregrounds = new Map<string, Foreground>()
  private readonly streams = new Map<string, Pending<Duplex>>()
  private readonly runs = new Map<string, Pending<unknown>>()
  /** Streams a machine dialled back, by the socket whose request opened them. */
  private readonly opened = new Map<WebSocket, { streams: Set<WebSocket>; onClose: () => void }>()
  private readonly heartbeat: ReturnType<typeof setInterval>

  constructor() {
    this.heartbeat = setInterval(() => this.beat(), HEARTBEAT_MS)
    this.heartbeat.unref()
  }

  /** A foreground socket took over its Connection; a previous one is replaced on the spot. */
  register(connectionId: string, socket: WebSocket) {
    const previous = this.foregrounds.get(connectionId)
    if (previous) {
      this.fail(previous.socket)
      previous.socket.close(CONNECTION_REPLACED, 'Connection replaced')
    }
    const foreground: Foreground = { socket, alive: true }
    this.foregrounds.set(connectionId, foreground)
    socket.on('message', (data: Buffer, binary: boolean) => {
      if (binary) return
      let frame: ResultFrame
      try {
        frame = JSON.parse(data.toString())
      } catch {
        return
      }
      if (frame?.type !== 'result' || typeof frame.id !== 'string') return
      const pending = this.runs.get(frame.id)
      if (pending?.socket !== socket) return
      if (frame.ok) pending.resolve(frame.value)
      else pending.reject(new Error(String(frame.error || 'Connection request failed')))
    })
    socket.on('pong', () => (foreground.alive = true))
    socket.once('close', () => this.drop(connectionId, foreground))
    socket.once('error', () => this.drop(connectionId, foreground))
    this.statusChanges.emit({ connectionId, online: true })
  }

  online(connectionId: string) {
    return this.foregrounds.has(connectionId)
  }

  /** The Connections a foreground keeps connected right now. */
  connected(): string[] {
    return [...this.foregrounds.keys()]
  }

  /** The Connection is gone: its machine link ends, and its next connect is refused at sign-in. */
  disconnect(connectionId: string) {
    const foreground = this.foregrounds.get(connectionId)
    if (!foreground) return
    this.fail(foreground.socket)
    foreground.socket.close(1000, 'Connection removed')
  }

  /** Asks the machine to open a stream and resolves with it once the machine dialled back. */
  async openStream(
    connectionId: string,
    stream: StreamRequest,
    options: RequestOptions = {},
  ): Promise<Duplex> {
    const { socket } = this.requireForeground(connectionId)
    return this.ask(this.streams, connectionId, socket, { type: 'open', stream }, options)
  }

  /** Offers a stream on a socket that is not (yet) a foreground one, such as an upgrading client. */
  async offer(
    socket: WebSocket,
    connectionId: string,
    stream: StreamRequest,
    options: RequestOptions = {},
  ): Promise<Duplex> {
    const closed = () => this.fail(socket)
    socket.once('close', closed)
    try {
      return await this.ask(this.streams, connectionId, socket, { type: 'open', stream }, options)
    } finally {
      socket.removeListener('close', closed)
    }
  }

  /** A machine dialled back for the stream `id` it was asked for. */
  acceptStream(connectionId: string, id: string, socket: WebSocket): boolean {
    const pending = this.streams.get(id)
    if (!pending || pending.connectionId !== connectionId) return false
    this.streams.delete(id)
    const stream = createWebSocketStream(socket, { autoDestroy: true })
    // ws hardcodes autoDestroy:false, so a peer-closed WebSocket emits 'end' without 'close'
    // unless the duplex is explicitly destroyed once readable data drains.
    stream.once('end', () => {
      if (!stream.destroyed) stream.destroy()
    })
    // A link that breaks mid-stream ends it; the consumer still learns through its own listener.
    stream.on('error', () => {})
    const close = () => socket.close(1001, 'Stream closed')
    stream.once('close', close)
    const owner = pending.socket
    let owned = this.opened.get(owner)
    if (!owned) {
      const onClose = () => this.endStreams(owner)
      owned = { streams: new Set<WebSocket>(), onClose }
      this.opened.set(owner, owned)
      owner.once('close', onClose)
    }
    owned.streams.add(socket)
    const forget = () => {
      owned.streams.delete(socket)
      if (!owned.streams.size && this.opened.get(owner) === owned) {
        this.opened.delete(owner)
        owner.off('close', owned.onClose)
      }
    }
    socket.once('close', forget)
    stream.once('close', forget)
    pending.resolve(stream)
    return true
  }

  /** Runs a closed-set machine-local operation. */
  async request(
    connectionId: string,
    request: MachineRequest,
    options: RequestOptions = {},
  ): Promise<unknown> {
    const { socket } = this.requireForeground(connectionId)
    return this.ask(this.runs, connectionId, socket, { type: 'run', request }, options)
  }

  close() {
    clearInterval(this.heartbeat)
    for (const foreground of this.foregrounds.values()) {
      this.fail(foreground.socket)
      foreground.socket.close(1001, 'Server stopping')
    }
    this.foregrounds.clear()
    this.statusChanges[Symbol.dispose]()
  }

  private requireForeground(connectionId: string) {
    const foreground = this.foregrounds.get(connectionId)
    if (!foreground) throw new ConnectionOffline()
    return foreground
  }

  /** A foreground socket is gone: everything it was asked for fails, and nothing waits on it. */
  private drop(connectionId: string, foreground: Foreground) {
    if (this.foregrounds.get(connectionId) !== foreground) return
    this.foregrounds.delete(connectionId)
    this.fail(foreground.socket)
    this.statusChanges.emit({ connectionId, online: false })
  }

  /** The socket is gone or given up: nothing asked on it will be answered, and its streams end. */
  private fail(socket: WebSocket) {
    for (const pending of [...this.streams.values(), ...this.runs.values()])
      if (pending.socket === socket) pending.reject(new ConnectionOffline())
    this.endStreams(socket)
  }

  /** A socket's streams belong to it: when it goes, they go. */
  private endStreams(socket: WebSocket) {
    const owned = this.opened.get(socket)
    if (!owned) return
    this.opened.delete(socket)
    socket.off('close', owned.onClose)
    for (const stream of owned.streams) stream.close(1001, 'Connection offline')
  }

  /** Sends a frame and waits for its answer in `waiting`, leaving nothing behind however it ends. */
  private async ask<T>(
    waiting: Map<string, Pending<T>>,
    connectionId: string,
    socket: WebSocket,
    frame: Omit<OpenFrame, 'id'> | Omit<RunFrame, 'id'>,
    { signal, timeoutMs }: RequestOptions,
  ): Promise<T> {
    signal?.throwIfAborted()
    const id = randomUUID()
    const limit = LIMITS[frame.type]
    const { promise, resolve, reject } = Promise.withResolvers<T>()
    const timer = setTimeout(() => reject(new Error(limit.message)), timeoutMs ?? limit.ms)
    timer.unref()
    const withdrawn = () => reject(signal!.reason)
    signal?.addEventListener('abort', withdrawn, { once: true })
    waiting.set(id, { connectionId, socket, resolve, reject })
    try {
      socket.send(JSON.stringify({ ...frame, id }), (error) => {
        if (error) reject(error)
      })
      return await promise
    } finally {
      waiting.delete(id)
      clearTimeout(timer)
      signal?.removeEventListener('abort', withdrawn)
    }
  }

  /** A foreground socket that missed a pong since the last round is treated as gone. */
  private beat() {
    for (const foreground of this.foregrounds.values()) {
      if (!foreground.alive) {
        foreground.socket.terminate()
        continue
      }
      foreground.alive = false
      try {
        foreground.socket.ping()
      } catch {}
    }
  }
}
