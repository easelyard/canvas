// What the server asks of this machine: its closed set of operations, and the streams it opens here.
import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import type { Server } from 'node:http'
import { createConnection, type Socket } from 'node:net'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { Duplex } from 'node:stream'
import { createWebSocketStream, type WebSocket } from 'ws'
import {
  PREVIEW_IDLE_MS,
  type MachineRequest,
  type OpenFrame,
  type RunFrame,
  type StreamRequest,
} from '../../shared/connect.ts'
import { isLoopbackHost } from '../../shared/loopback.ts'
import { isSocketPath } from '../../shared/socket-path.ts'
import { localCoreSocket } from '../../server/core/endpoint.ts'
import { localHerdrSockets } from '../../server/herdr/api.ts'
import type { ConnectConfig } from '../config.ts'
import { quoteSegment, serveStatic } from '../static-server.ts'
import { CanvasError } from '../errors.ts'
import { readFileTo, regularFiles } from './files.ts'
import { removeInboxFiles, writeInboxFile } from './inbox.ts'
import { dialStream, send } from './socket.ts'
import { startLocalRuntime } from './start-runtime.ts'

/** Answers one operation the server asked for. */
export async function runOperation(socket: WebSocket, frame: RunFrame) {
  try {
    const value = await operate(frame.request)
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
  // Canvas stops an idle preview first; this ends one whose stop never arrived.
  const idle = setTimeout(stopPreview, 2 * PREVIEW_IDLE_MS, id)
  server.on('request', () => idle.refresh())
  server.once('close', () => clearTimeout(idle))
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
    case 'start-runtime':
      return startLocalRuntime(request)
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
export async function openStream(frame: OpenFrame, config: ConnectConfig) {
  const socket = await dialStream(config, frame.id).catch(() => undefined)
  if (!socket) return
  try {
    const stream = createWebSocketStream(socket, { autoDestroy: true })
    stream.on('error', () => {})
    stream.once('end', () => {
      if (!stream.destroyed) stream.destroy()
    })
    await serveStream(stream, frame.stream)
  } catch {
    socket.terminate()
  }
}

/**
 * The first `size` bytes of a duplex, then nothing more: the reader stops on the declared length
 * instead of an end a WebSocket cannot send, leaving the stream open for the answer.
 */
async function* exactBytes(stream: Duplex, size: number): AsyncGenerator<Buffer> {
  if (size === 0) return
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    if (chunk.length > size) throw new CanvasError('Excess upload bytes')
    yield chunk
    size -= chunk.length
    if (size === 0) return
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
  if (isSocketPath(path, process.platform)) return path
  throw new CanvasError('Invalid runtime socket path')
}

function pipeToSocket(stream: Duplex, target: string | { host: string; port: number }) {
  if (stream.destroyed) return Promise.resolve()
  const socket: Socket =
    typeof target === 'string'
      ? createConnection(target)
      : createConnection({ host: target.host, port: target.port })
  return new Promise<void>((resolve) => {
    let settled = false
    const close = () => {
      if (settled) return
      settled = true
      if (!socket.destroyed) socket.destroy()
      if (!stream.destroyed) stream.destroy()
      resolve()
    }
    stream.on('error', close)
    socket.on('error', close)
    socket.once('close', close)
    stream.once('close', close)
    socket.pipe(stream)
    stream.pipe(socket)
  })
}
