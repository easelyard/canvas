// Forwards one browser request to an HTTP service on a machine, over a stream of its own.
//
// What a proxy lets through is its caller's policy: this module only drops what must never cross
// any of them, and moves the bytes.
import {
  request as httpRequest,
  type ClientRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from 'node:http'
import type { Socket } from 'node:net'
import type { Duplex } from 'node:stream'

const HOP_BY_HOP = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]
/** What is between the browser and Canvas alone. */
const PRIVATE = ['cookie', 'authorization', 'host', 'origin', 'referer', 'forwarded']

export interface ProxyTarget {
  path: string
  /** Opens a stream to the service. */
  open(): Promise<Duplex>
  /** The headers sent to the service, read once its stream is open. */
  requestHeaders(): OutgoingHttpHeaders
  /** The headers returned to the browser for those of the service. */
  responseHeaders(headers: IncomingHttpHeaders): OutgoingHttpHeaders
}

function without(headers: IncomingHttpHeaders, blocked: readonly string[]): OutgoingHttpHeaders {
  const named = String(headers.connection || '')
    .toLowerCase()
    .split(/\s*,\s*/u)
  const dropped = new Set([...HOP_BY_HOP, ...named, ...blocked])
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !dropped.has(name)))
}

/** A browser's headers as any service may see them. */
export function forwardedHeaders(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  return Object.fromEntries(
    Object.entries(without(headers, PRIVATE)).filter(
      ([name]) => !name.startsWith('x-forwarded-') && !name.startsWith('sec-fetch-'),
    ),
  )
}

/** Response headers that would change how the browser treats Canvas itself. */
const ORIGIN = [
  'set-cookie',
  'clear-site-data',
  'service-worker-allowed',
  'strict-transport-security',
  'nel',
  'report-to',
  'reporting-endpoints',
]

/** A service's headers as a browser may see them, less those the caller blocks. */
export const returnedHeaders = (headers: IncomingHttpHeaders, blocked: readonly string[] = []) =>
  without(headers, [...ORIGIN, ...blocked])

/**
 * One HTTP request over one machine stream. The stream is a WebSocket duplex, not a net.Socket:
 * Node's own request timeout calls `socket.setTimeout` and would crash the server, so waiting for
 * the headers, or for an upgrade, is a timer here instead. The stream is left alone once they
 * arrive.
 */
function streamRequest(
  stream: Duplex,
  options: { method?: string; path: string; headers: OutgoingHttpHeaders },
  timeoutMs: number,
): ClientRequest {
  const upstream = httpRequest({ ...options, createConnection: () => stream as unknown as Socket })
  const timer = setTimeout(() => upstream.destroy(new Error('Machine stream timed out')), timeoutMs)
  timer.unref()
  const clear = () => clearTimeout(timer)
  upstream.once('response', clear)
  upstream.once('upgrade', clear)
  upstream.once('error', clear)
  upstream.once('close', clear)
  return upstream
}

/** Answers a browser's request with the service's response, or 502 and `unavailable`. */
export async function proxyRequest(
  request: IncomingMessage,
  response: ServerResponse,
  target: ProxyTarget,
  unavailable: string,
): Promise<void> {
  const fail = () => {
    if (response.headersSent) response.destroy()
    else if (!response.destroyed) response.writeHead(502).end(unavailable)
  }
  try {
    const stream = await target.open()
    if (response.destroyed) return void stream.destroy()
    const { method } = request
    const upstream = streamRequest(
      stream,
      { method, path: target.path, headers: target.requestHeaders() },
      30_000,
    )
    upstream.once('response', (incoming) => {
      const status = incoming.statusCode
      if (!status || status < 100 || status > 999) {
        incoming.destroy()
        fail()
        return
      }
      response.writeHead(status, target.responseHeaders(incoming.headers))
      incoming.once('error', () => response.destroy())
      incoming.pipe(response)
    })
    upstream.once('error', fail)
    response.once('close', () => upstream.destroy())
    request.pipe(upstream)
  } catch {
    fail()
  }
}

/** Joins a browser's WebSocket to the service's, once the service accepts the upgrade. */
export async function proxyUpgrade(
  socket: Duplex,
  head: Buffer,
  target: ProxyTarget,
): Promise<void> {
  const cancel = () => socket.destroy()
  socket.on('error', cancel)
  try {
    const stream = await target.open()
    if (socket.destroyed) return void stream.destroy()
    const upstream = streamRequest(
      stream,
      {
        path: target.path,
        headers: { ...target.requestHeaders(), connection: 'Upgrade', upgrade: 'websocket' },
      },
      10_000,
    )
    upstream.once('response', (incoming) => {
      incoming.destroy()
      refuseUpgrade(socket, '502 Bad Gateway')
    })
    upstream.once('upgrade', (response, peer, remaining) => {
      const headers = {
        ...target.responseHeaders(response.headers),
        connection: 'Upgrade',
        upgrade: 'websocket',
      }
      const headerLines = Object.entries(headers)
        .flatMap(([name, value]) => {
          if (value === undefined) return []
          if (Array.isArray(value)) return value.map((item) => `${name}: ${item}\r\n`)
          return [`${name}: ${value}\r\n`]
        })
        .join('')
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${headerLines}\r\n`)
      if (remaining.length) socket.write(remaining)
      if (head.length) peer.write(head)
      peer.on('error', cancel)
      peer.once('close', cancel)
      socket.once('close', () => peer.destroy())
      socket.pipe(peer)
      peer.pipe(socket)
    })
    upstream.once('error', cancel)
    socket.once('close', () => upstream.destroy())
    upstream.end()
  } catch {
    cancel()
  }
}

export function refuseUpgrade(socket: Duplex, status: `${number} ${string}`) {
  // The client may reset before it reads the answer; a reset is the connection's end, not an error
  // the server has not answered.
  socket.on('error', () => socket.destroy())
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`, () => socket.destroy())
}
