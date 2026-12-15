// Machine connections: the foreground socket of each Connection, and what is opened through it.
//
// Every request names a Connection. Short commands never register here; only the foreground
// `canvas connect` does, and it is the one that can answer server-initiated work. A stream is a
// WebSocket the machine dials back for that stream alone; the control socket carries JSON only.
import type { Duplex } from 'node:stream'
import { randomUUID } from 'node:crypto'
import WebSocket, { createWebSocketStream } from 'ws'
import { CONNECTION_REPLACED } from '../shared/connect.ts'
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

type Run = {
  connectionId: string
  resolve(value: unknown): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

type Pending<T> = {
  connectionId: string
  /** The socket the offer was sent on; a stream dialled back for it dies with that socket. */
  socket: WebSocket
  /** The foreground whose socket carried the offer, when the offer was a foreground one. */
  foreground?: Foreground
  onClose(): void
  resolve(value: T): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

type Foreground = {
  socket: WebSocket
  alive: boolean
  streams: Map<string, Pending<Duplex>>
  runs: Map<string, Run>
}

const STREAM_OPEN_MS = 15_000
const RUN_MS = 60_000
const HEARTBEAT_MS = 30_000

export class ConnectService {
  private readonly foregrounds = new Map<string, Foreground>()
  private readonly streams = new Map<string, Pending<Duplex>>()
  private readonly heartbeat: ReturnType<typeof setInterval>

  constructor() {
    this.heartbeat = setInterval(() => this.beat(), HEARTBEAT_MS)
    this.heartbeat.unref()
  }

  /** A foreground socket took over its Connection; a previous one is replaced on the spot. */
  register(connectionId: string, socket: WebSocket) {
    const previous = this.foregrounds.get(connectionId)
    if (previous) {
      this.fail(previous, new ConnectionOffline())
      previous.socket.close(CONNECTION_REPLACED, 'Connection replaced')
    }
    const foreground: Foreground = { socket, alive: true, streams: new Map(), runs: new Map() }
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
      const pending = foreground.runs.get(frame.id)
      if (!pending) return
      foreground.runs.delete(frame.id)
      clearTimeout(pending.timer)
      if (frame.ok) pending.resolve(frame.value)
      else pending.reject(new Error(String(frame.error || 'Connection request failed')))
    })
    socket.on('pong', () => (foreground.alive = true))
    socket.once('close', () => this.drop(connectionId, foreground))
    socket.once('error', () => this.drop(connectionId, foreground))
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
    this.fail(foreground, new ConnectionOffline())
    foreground.socket.close(1000, 'Connection removed')
  }

  /** Asks the machine to open a stream and resolves with it once the machine dialled back. */
  async openStream(
    connectionId: string,
    stream: StreamRequest,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<Duplex> {
    return this.offer(this.requireForeground(connectionId).socket, connectionId, stream, options)
  }

  /** Offers a stream on a socket that is not (yet) a foreground one, such as an upgrading client. */
  offer(
    socket: WebSocket,
    connectionId: string,
    stream: StreamRequest,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<Duplex> {
    const foreground = this.foregrounds.get(connectionId)
    options.signal?.throwIfAborted()
    const id = randomUUID()
    const frame: OpenFrame = { type: 'open', id, stream }
    return new Promise<Duplex>((resolve, reject) => {
      // Only a foreground's own socket owns its offers; a client upgrading a request keeps its
      // offer on the socket it was sent on, whatever foreground the connection has meanwhile.
      const owner = socket === foreground?.socket ? foreground : undefined
      const timer = setTimeout(() => {
        this.streams.delete(id)
        owner?.streams.delete(id)
        socket.removeListener('close', pending.onClose)
        reject(new Error('Connection stream timed out'))
      }, options.timeoutMs ?? STREAM_OPEN_MS)
      timer.unref()
      const pending: Pending<Duplex> = {
        connectionId,
        socket,
        ...(owner ? { foreground: owner } : {}),
        onClose: () => {
          if (!this.streams.delete(id)) return
          owner?.streams.delete(id)
          clearTimeout(timer)
          reject(new ConnectionOffline())
        },
        resolve,
        reject,
        timer,
      }
      this.streams.set(id, pending)
      owner?.streams.set(id, pending)
      socket.once('close', pending.onClose)
      options.signal?.addEventListener(
        'abort',
        () => {
          if (!this.streams.delete(id)) return
          owner?.streams.delete(id)
          clearTimeout(timer)
          socket.removeListener('close', pending.onClose)
          reject(options.signal!.reason)
        },
        { once: true },
      )
      socket.send(JSON.stringify(frame), (error) => {
        if (!error) return
        this.streams.delete(id)
        owner?.streams.delete(id)
        clearTimeout(timer)
        socket.removeListener('close', pending.onClose)
        reject(error)
      })
    })
  }

  /** A machine dialled back for the stream `id` it was asked for. */
  acceptStream(connectionId: string, id: string, socket: WebSocket): boolean {
    const pending = this.streams.get(id)
    if (!pending || pending.connectionId !== connectionId) return false
    this.streams.delete(id)
    pending.foreground?.streams.delete(id)
    clearTimeout(pending.timer)
    pending.socket.removeListener('close', pending.onClose)
    const stream = createWebSocketStream(socket, { autoDestroy: true })
    // A link that breaks mid-stream ends it; the consumer still learns through its own listener.
    stream.on('error', () => {})
    const close = () => socket.close(1001, 'Stream closed')
    stream.once('close', close)
    pending.resolve(stream)
    return true
  }

  /** Runs a closed-set machine-local operation. */
  async request(
    connectionId: string,
    request: MachineRequest,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<unknown> {
    const foreground = this.requireForeground(connectionId)
    options.signal?.throwIfAborted()
    const id = randomUUID()
    const frame: RunFrame = { type: 'run', id, request }
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        foreground.runs.delete(id)
        reject(new Error('Connection request timed out'))
      }, options.timeoutMs ?? RUN_MS)
      timer.unref()
      foreground.runs.set(id, { connectionId, resolve, reject, timer })
      options.signal?.addEventListener(
        'abort',
        () => {
          if (!foreground.runs.delete(id)) return
          clearTimeout(timer)
          reject(options.signal!.reason)
        },
        { once: true },
      )
      foreground.socket.send(JSON.stringify(frame), (error) => {
        if (!error) return
        foreground.runs.delete(id)
        clearTimeout(timer)
        reject(error)
      })
    })
  }

  close() {
    clearInterval(this.heartbeat)
    for (const foreground of this.foregrounds.values()) {
      this.fail(foreground, new ConnectionOffline())
      foreground.socket.close(1001, 'Server stopping')
    }
    this.foregrounds.clear()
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
    this.fail(foreground, new ConnectionOffline())
  }

  private fail(foreground: Foreground, error: Error) {
    for (const [id, pending] of foreground.streams) {
      this.streams.delete(id)
      clearTimeout(pending.timer)
      pending.socket.removeListener('close', pending.onClose)
      pending.reject(error)
    }
    foreground.streams.clear()
    for (const pending of foreground.runs.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    foreground.runs.clear()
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
