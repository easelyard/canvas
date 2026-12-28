import { randomBytes } from 'node:crypto'
import type {
  IncomingHttpHeaders,
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from 'node:http'
import { isIP } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import type { Duplex } from 'node:stream'
import { RequestError } from './errors.ts'
import { machines } from './machine.ts'
import { isLoopbackHost } from '../shared/loopback.ts'
import { connectionKey, type Connection } from './model.ts'
import type { Store } from './state.ts'
import {
  forwardedHeaders,
  proxyRequest,
  proxyUpgrade,
  refuseUpgrade,
  returnedHeaders,
  type ProxyTarget,
} from './http-proxy.ts'

const PREFIX = '/api/forward/'
const IDLE = 30 * 60_000
const SANDBOX =
  "sandbox allow-scripts allow-forms allow-downloads allow-popups allow-modals; object-src 'none'"
/** A service's own word on who may embed or read it: the sandbox replaces it. */
const EMBEDDING_POLICY = [
  'content-security-policy',
  'content-security-policy-report-only',
  'x-frame-options',
  'access-control-allow-credentials',
  'access-control-allow-origin',
]
export function webUrl(value: unknown): URL {
  if (typeof value !== 'string' || value.length > 8192 || /[\x00-\x20\x7f]/u.test(value))
    throw new RequestError(400, 'Invalid web address')
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new RequestError(400, 'Use an HTTP or HTTPS address')
  return url
}
export function loopbackHost(url: URL): string | undefined {
  const host = url.hostname.toLowerCase()
  if (host === '[::1]' || host === '[::]') return '::1'
  if (host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0') return '127.0.0.1'
  if (isLoopbackHost(host)) return host
}
interface Grant {
  id: string
  session: string
  connectionId: string
  connectionKey: string
  origin: string
  host: string
  port: number
  protocol: string
  used: number
  /** What this grant serves right now: responses and upgraded sockets. */
  open: Set<ServerResponse | Duplex>
}
export interface OpenedUrl {
  url: string
  forwarded: boolean
}

/** Only a registered connection's loopback service is reachable through a scoped grant. */
/** TLS to a forwarded service: a host name names itself, an IP address has no server name. */
export function tlsOptions(origin: string): { servername?: string } {
  const host = new URL(origin).hostname.replace(/^\[|\]$/gu, '')
  return isIP(host) ? {} : { servername: host }
}

export class UrlForwardService {
  private grants = new Map<string, Grant>()
  private timer: ReturnType<typeof setInterval>
  private closed = false
  private readonly store
  private readonly now

  constructor(store: Store, now = Date.now) {
    this.store = store
    this.now = now
    store.on('sessions', this.prune)
    store.on('change', this.prune)
    this.timer = setInterval(this.prune, 60_000)
    this.timer.unref()
  }
  open(connection: Connection, value: unknown, session: string): OpenedUrl {
    if (this.closed) throw new RequestError(503, 'Web service closed')
    if (!this.store.access.hasSession(session)) throw new RequestError(401, 'Please sign in')
    const current = this.store.get<Connection>('connection', connection.id)
    if (!current || connectionKey(current) !== connectionKey(connection))
      throw new RequestError(409, 'Connection changed')
    this.prune()
    const url = webUrl(value),
      host = loopbackHost(url)
    if (!host) return { url: url.href, forwarded: false }
    const key = connectionKey(connection),
      port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    let grant = this.grants
      .values()
      .find(
        (g) =>
          g.session === session &&
          g.connectionId === connection.id &&
          g.connectionKey === key &&
          g.origin === url.origin,
      )
    if (!grant) {
      if (this.grants.size >= 64) throw new RequestError(429, 'Too many open web services')
      grant = {
        id: randomBytes(32).toString('base64url'),
        session,
        connectionId: connection.id,
        connectionKey: key,
        origin: url.origin,
        host,
        port,
        protocol: url.protocol,
        used: this.now(),
        open: new Set(),
      }
      this.grants.set(grant.id, grant)
    }
    grant.used = this.now()
    return { url: `${PREFIX}${grant.id}${url.pathname}${url.search}${url.hash}`, forwarded: true }
  }
  private valid(grant: Grant) {
    const connection = this.store.get<Connection>('connection', grant.connectionId)
    return (
      this.store.access.hasSession(grant.session) &&
      !!connection &&
      connectionKey(connection) === grant.connectionKey &&
      (grant.open.size > 0 || this.now() - grant.used < IDLE)
    )
  }
  private remove(grant: Grant) {
    this.grants.delete(grant.id)
    for (const open of grant.open) open.destroy()
  }
  private prune = () => {
    for (const grant of this.grants.values()) if (!this.valid(grant)) this.remove(grant)
  }
  closeConnection(connectionId: string) {
    for (const grant of this.grants.values())
      if (grant.connectionId === connectionId) this.remove(grant)
  }
  close() {
    this.closed = true
    clearInterval(this.timer)
    this.store.off('sessions', this.prune)
    this.store.off('change', this.prune)
    for (const grant of this.grants.values()) this.remove(grant)
  }
  private target(request: IncomingMessage) {
    const url = new URL(request.url || '/', 'http://canvas.invalid')
    const match = /^\/api\/forward\/([A-Za-z0-9_-]{43})(\/.*)?$/u.exec(url.pathname)
    const grant = match && this.grants.get(match[1]!)
    if (!grant) return
    if (!this.valid(grant)) {
      this.remove(grant)
      return
    }
    grant.used = this.now()
    return { grant, path: (match![2] || '/') + url.search }
  }
  /** The service, for one request: a machine stream of its own, cut off when the grant ends. */
  private serve(
    request: IncomingMessage,
    open: ServerResponse | Duplex,
    { grant, path }: { grant: Grant; path: string },
  ): ProxyTarget {
    grant.open.add(open)
    open.once('close', () => {
      grant.used = this.now()
      grant.open.delete(open)
    })
    return {
      path,
      open: () => this.stream(grant),
      requestHeaders: () => this.requestHeaders(request, grant),
      responseHeaders: (headers) => this.responseHeaders(headers, request, grant, path),
    }
  }
  private async stream(grant: Grant): Promise<Duplex> {
    const connection = this.store.get<Connection>('connection', grant.connectionId)!
    const { host, port } = grant
    const stream = await machines().stream(connection, { kind: 'url', host, port })
    if (grant.protocol !== 'https:') return stream
    return tlsConnect({ socket: stream, ...tlsOptions(grant.origin) })
  }
  private requestHeaders(request: IncomingMessage, grant: Grant): OutgoingHttpHeaders {
    const headers = forwardedHeaders(request.headers)
    headers.host = new URL(grant.origin).host
    if (request.headers.origin) headers.origin = grant.origin
    headers['x-forwarded-prefix'] = this.prefix(request, grant)
    return headers
  }
  private prefix(request: IncomingMessage, grant: Grant) {
    const prefix = request.headers['x-forwarded-prefix']
    return (
      (typeof prefix === 'string' && /^(?:\/[A-Za-z0-9_-]+)*\/?$/u.test(prefix)
        ? prefix.replace(/\/$/u, '')
        : '') +
      PREFIX +
      grant.id
    )
  }
  private responseHeaders(
    headers: IncomingHttpHeaders,
    request: IncomingMessage,
    grant: Grant,
    path: string,
  ): OutgoingHttpHeaders {
    const result = returnedHeaders(headers, EMBEDDING_POLICY)
    if (headers.location) {
      try {
        const location = new URL(headers.location, grant.origin + path)
        if (location.origin === grant.origin)
          result.location =
            this.prefix(request, grant) + location.pathname + location.search + location.hash
      } catch {
        delete result.location
      }
    }
    result['content-security-policy'] = SANDBOX
    result['cross-origin-resource-policy'] = 'cross-origin'
    result['access-control-allow-origin'] = '*'
    result['referrer-policy'] = 'no-referrer'
    result['cache-control'] = 'no-store'
    result['x-content-type-options'] = 'nosniff'
    return result
  }
  handle(request: IncomingMessage, response: ServerResponse): boolean {
    if (!request.url?.startsWith(PREFIX)) return false
    const target = this.target(request)
    if (!target || ['CONNECT', 'TRACE'].includes(request.method || '')) {
      response.writeHead(404).end('Web service unavailable')
      return true
    }
    if (request.method === 'OPTIONS' && request.headers['access-control-request-method']) {
      response
        .writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-Requested-With',
          'Access-Control-Max-Age': '600',
        })
        .end()
      return true
    }
    void proxyRequest(
      request,
      response,
      this.serve(request, response, target),
      'Web service unavailable',
    )
    return true
  }
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    if (!request.url?.startsWith(PREFIX)) return false
    const target = this.target(request)
    if (!target || request.headers.upgrade?.toLowerCase() !== 'websocket') {
      refuseUpgrade(socket, '404 Not Found')
      return true
    }
    void proxyUpgrade(socket, head, this.serve(request, socket, target))
    return true
  }
}
