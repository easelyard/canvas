import { Duplex, PassThrough, Writable, type Readable } from 'node:stream'
import type { WebSocket, RawData } from 'ws'

const SOCKET_OPEN_MS = 15_000
const EXEC_TIMEOUT_MS = 60_000
const MAX_OUTPUT = 16 * 1024 * 1024
const HEADER_SIZE = 5

const lane = {
  socket: 0,
  stdout: 1,
  stderr: 2,
  stdin: 3,
} as const

type ExecResult = { stdout: Buffer; stderr: Buffer; code: number | null }
type ExecOptions = {
  signal?: AbortSignal
  timeoutMs?: number
  input?: string | Buffer | AsyncIterable<Uint8Array>
}

interface SocketRequest {
  kind: 'socket'
  resolve(stream: Duplex): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
  stream?: MuxSocket
}

interface ExecRequest {
  kind: 'exec'
  resolve(code: number | null): void
  reject(error: Error): void
  stdout: PassThrough
  stderr: PassThrough
  timer: ReturnType<typeof setTimeout>
  signal?: AbortSignal
  abort?: () => void
  stop(): void
}

type Request = SocketRequest | ExecRequest

interface Connection {
  socket: WebSocket
  requests: Map<number, Request>
}

const socketPathPattern = /^\/(?:[^\x00-\x20\x7f]+\/?)*$/u

function asError(error: unknown, fallback = 'Canvas connection closed') {
  return error instanceof Error ? error : new Error(fallback)
}

function collect(stream: Readable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    stream.on('data', (chunk: Buffer) => chunks.push(chunk))
    stream.once('error', reject)
    stream.once('end', () => resolve(Buffer.concat(chunks)))
  })
}

function binaryFrame(id: number, channel: number, bytes: Uint8Array) {
  const frame = Buffer.allocUnsafe(HEADER_SIZE + bytes.byteLength)
  frame.writeUInt32BE(id, 0)
  frame[4] = channel
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).copy(frame, HEADER_SIZE)
  return frame
}

function parseBinaryFrame(data: Buffer) {
  if (data.length < HEADER_SIZE) return
  const id = data.readUInt32BE(0)
  const channel = data[4]!
  if (channel > lane.stdin) return
  return { id, channel, bytes: data.subarray(HEADER_SIZE) }
}

function binary(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data
  if (Array.isArray(data)) return Buffer.concat(data)
  if (data instanceof ArrayBuffer) return Buffer.from(data)
  return Buffer.from(data as ArrayBuffer)
}

class MuxSocket extends Duplex {
  private remotelyClosed = false

  constructor(
    readonly id: number,
    private readonly send: (message: object) => void,
    private readonly sendBytes: (
      channel: number,
      bytes: Uint8Array,
      done: (error?: Error) => void,
    ) => void,
    private readonly forget: () => void,
  ) {
    super()
  }

  _read() {}

  _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void) {
    this.sendBytes(lane.socket, chunk, done)
  }

  _final(done: (error?: Error | null) => void) {
    try {
      this.send({ type: 'stream-end', id: this.id })
      done()
    } catch (error) {
      done(asError(error))
    }
  }

  _destroy(error: Error | null, done: (error?: Error | null) => void) {
    if (!this.remotelyClosed) {
      try {
        this.send({ type: 'stream-close', id: this.id })
      } catch {}
    }
    this.forget()
    done(error)
  }

  receive(bytes: Buffer) {
    if (!this.destroyed) this.push(bytes)
  }

  receiveEnd() {
    this.push(null)
  }

  receiveClose() {
    this.remotelyClosed = true
    this.destroy()
  }
}

/** One authenticated Canvas client per machine, with commands and Unix sockets on that link. */
export class ConnectTransport {
  private readonly connections = new Map<string, Connection>()
  private nextId = 1

  register(connectionId: string, socket: WebSocket) {
    const previous = this.connections.get(connectionId)
    if (previous) {
      this.remove(connectionId, previous)
      previous.socket.close(1008, 'Connection replaced')
    }
    const connection: Connection = { socket, requests: new Map() }
    this.connections.set(connectionId, connection)
    socket.on('message', (data, isBinary) => this.receive(connection, data, isBinary))
    socket.once('close', () => this.remove(connectionId, connection))
    socket.once('error', () => this.remove(connectionId, connection))
    return () => this.remove(connectionId, connection)
  }

  openSocket(connectionId: string, path: string): Promise<Duplex> {
    if (!socketPathPattern.test(path) || path.length > 1000)
      throw new Error('Invalid Unix socket path')
    const connection = this.requireConnection(connectionId)
    const id = this.id(connection)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.reject(connection, id, new Error('Connect socket request timed out'))
      }, SOCKET_OPEN_MS)
      timer.unref()
      const stream = new MuxSocket(
        id,
        (message) => this.send(connection, message),
        (channel, bytes, done) => this.sendBytes(connection, id, channel, bytes, done),
        () => connection.requests.delete(id),
      )
      connection.requests.set(id, { kind: 'socket', resolve, reject, timer, stream })
      try {
        this.send(connection, { type: 'socket-open', id, path })
      } catch (error) {
        this.reject(connection, id, asError(error))
      }
    })
  }

  spawnOperation(
    connectionId: string,
    operation: string,
    args: string[],
    options: ExecOptions = {},
  ) {
    const connection = this.requireConnection(connectionId)
    options.signal?.throwIfAborted()
    const id = this.id(connection)
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    let resolveExit!: (code: number | null) => void
    let rejectExit!: (error: Error) => void
    const exited = new Promise<number | null>((resolve, reject) => {
      resolveExit = resolve
      rejectExit = reject
    })
    const request: ExecRequest = {
      kind: 'exec',
      resolve: (code) => {
        stdout.end()
        stderr.end()
        resolveExit(code)
      },
      reject: (error) => {
        stdout.destroy(error)
        stderr.destroy(error)
        rejectExit(error)
      },
      stdout,
      stderr,
      timer: undefined!,
      signal: options.signal,
      stop: () => this.stopExec(connection, id),
    }
    const input = new Writable({
      write: (chunk: Buffer, _encoding, done) =>
        this.sendBytes(connection, id, lane.stdin, chunk, done),
      final: (done) => {
        try {
          this.send(connection, { type: 'stream-end', id })
          done()
        } catch (error) {
          done(asError(error))
        }
      },
    })
    request.timer = setTimeout(() => {
      request.stop()
      this.reject(connection, id, new Error('Connect command timed out'))
    }, options.timeoutMs ?? EXEC_TIMEOUT_MS)
    request.timer.unref()
    if (options.signal) {
      request.abort = () => {
        request.stop()
        this.reject(connection, id, asError(options.signal?.reason, 'Connect command cancelled'))
      }
      options.signal.addEventListener('abort', request.abort, { once: true })
    }
    connection.requests.set(id, request)
    try {
      this.send(connection, { type: 'exec', id, operation, args })
      if (options.input !== undefined) void this.writeInput(connection, id, options.input)
      else input.end()
    } catch (error) {
      this.reject(connection, id, asError(error))
    }
    return {
      id,
      stdin: options.input === undefined ? input : undefined,
      stdout,
      stderr,
      exited,
      stop: request.stop,
    }
  }

  private async writeInput(connection: Connection, id: number, input: ExecOptions['input']) {
    try {
      if (typeof input === 'string' || Buffer.isBuffer(input)) {
        await this.sendBytesAsync(connection, id, lane.stdin, Buffer.from(input))
      } else if (input) {
        for await (const chunk of input) {
          if (!connection.requests.has(id)) return
          await this.sendBytesAsync(connection, id, lane.stdin, chunk)
        }
      }
      if (connection.requests.has(id)) this.send(connection, { type: 'stream-end', id })
    } catch (error) {
      this.reject(connection, id, asError(error))
    }
  }

  async execute(
    connectionId: string,
    operation: string,
    args: string[],
    options: ExecOptions = {},
  ): Promise<ExecResult> {
    const process = this.spawnOperation(connectionId, operation, args, options)
    const [stdout, stderr, code] = await Promise.all([
      collect(process.stdout),
      collect(process.stderr),
      process.exited,
    ])
    if (stdout.length + stderr.length > MAX_OUTPUT)
      throw new Error('Connect command output is too large')
    return { stdout, stderr, code }
  }

  private sendBytesAsync(connection: Connection, id: number, channel: number, bytes: Uint8Array) {
    return new Promise<void>((resolve, reject) =>
      this.sendBytes(connection, id, channel, bytes, (error) =>
        error ? reject(error) : resolve(),
      ),
    )
  }

  private receive(connection: Connection, data: RawData, isBinary: boolean) {
    if (isBinary) {
      const frame = parseBinaryFrame(binary(data))
      if (!frame) return
      const request = connection.requests.get(frame.id)
      if (!request || request.kind !== 'exec') {
        if (request?.kind === 'socket' && frame.channel === lane.socket)
          request.stream?.receive(frame.bytes)
        return
      }
      if (frame.channel === lane.stdout) request.stdout.write(frame.bytes)
      else if (frame.channel === lane.stderr) request.stderr.write(frame.bytes)
      return
    }

    let message: Record<string, unknown>
    try {
      const value: unknown = JSON.parse(binary(data).toString())
      if (!value || typeof value !== 'object' || Array.isArray(value)) return
      message = value as Record<string, unknown>
    } catch {
      return
    }
    if (typeof message.id !== 'number') return
    const request = connection.requests.get(message.id)
    if (!request) return
    if (message.type === 'socket-opened' && request.kind === 'socket') {
      clearTimeout(request.timer)
      request.resolve(request.stream!)
    } else if (message.type === 'socket-error' && request.kind === 'socket') {
      this.reject(
        connection,
        message.id,
        new Error(typeof message.error === 'string' ? message.error : 'Connect socket failed'),
      )
    } else if (message.type === 'stream-end' && request.kind === 'socket') {
      request.stream?.receiveEnd()
    } else if (message.type === 'stream-close' && request.kind === 'socket') {
      connection.requests.delete(message.id)
      request.stream?.receiveClose()
    } else if (message.type === 'exec-exit' && request.kind === 'exec') {
      this.finishExec(connection, message.id, request, message.code)
    }
  }

  private finishExec(connection: Connection, id: number, request: ExecRequest, code: unknown) {
    this.clearRequest(connection, id, request)
    request.resolve(typeof code === 'number' && Number.isInteger(code) ? code : null)
  }

  private send(connection: Connection, message: object) {
    if (connection.socket.readyState !== 1) throw new Error('Canvas Connect client is offline')
    connection.socket.send(JSON.stringify(message))
  }

  private stopExec(connection: Connection, id: number) {
    if (connection.socket.readyState === 1)
      connection.socket.send(JSON.stringify({ type: 'exec-stop', id }))
  }

  private sendBytes(
    connection: Connection,
    id: number,
    channel: number,
    bytes: Uint8Array,
    done: (error?: Error) => void,
  ) {
    if (connection.socket.readyState !== 1) {
      done(new Error('Canvas Connect client is offline'))
      return
    }
    connection.socket.send(binaryFrame(id, channel, bytes), (error) => done(error))
  }

  private requireConnection(id: string) {
    const connection = this.connections.get(id)
    if (!connection || connection.socket.readyState !== 1)
      throw new Error('Canvas Connect client is offline')
    return connection
  }

  private id(connection: Connection) {
    while (!this.nextId || connection.requests.has(this.nextId))
      this.nextId = this.nextId === 0xffffffff ? 1 : this.nextId + 1
    const id = this.nextId
    this.nextId = id === 0xffffffff ? 1 : id + 1
    return id
  }

  private reject(connection: Connection, id: number, error: Error) {
    const request = connection.requests.get(id)
    if (!request) return
    this.clearRequest(connection, id, request)
    request.reject(error)
  }

  private clearRequest(connection: Connection, id: number, request: Request) {
    connection.requests.delete(id)
    clearTimeout(request.timer)
    if (request.kind === 'exec' && request.signal && request.abort)
      request.signal.removeEventListener('abort', request.abort)
  }

  private remove(connectionId: string, connection: Connection) {
    if (this.connections.get(connectionId) === connection) this.connections.delete(connectionId)
    for (const [id, request] of connection.requests) {
      this.reject(connection, id, new Error('Canvas Connect client disconnected'))
      if (request.kind === 'socket') request.stream?.destroy()
    }
  }

  close() {
    for (const [connectionId, connection] of this.connections) {
      connection.socket.close(1001, 'Canvas stopping')
      this.remove(connectionId, connection)
    }
  }

  closeConnection(connectionId: string) {
    const connection = this.connections.get(connectionId)
    if (!connection) return
    this.remove(connectionId, connection)
    connection.socket.close(1008, 'Connection removed')
  }
}

export const connectTransport = new ConnectTransport()
