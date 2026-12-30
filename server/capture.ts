import { randomBytes } from 'node:crypto'
import type {
  IncomingHttpHeaders,
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from 'node:http'
import type { Duplex } from 'node:stream'
import { machines } from './machine.ts'
import { connectionKey, type Connection } from './model.ts'
import type { Store } from './state.ts'
import type { CaptureDescriptor } from '../shared/capture.ts'
import type { Refusal } from '../shared/doctor.ts'
import { CaptureCookies } from './capture-cookies.ts'
import { captureRequestBase, normalizeCapturePublicBase } from './capture-address.ts'
import {
  forwardedHeaders,
  proxyRequest,
  proxyUpgrade,
  refuseUpgrade,
  returnedHeaders,
  type ProxyTarget,
} from './http-proxy.ts'
import { jsonLine, LineSplitter } from './lines.ts'

const PREFIX = '/api/capture/'
const unavailable = 'Captured application unavailable'

/** Public failure categories; transport responses never expose internal errors. */
export class CaptureError extends Error {
  readonly reason

  constructor(
    reason:
      | 'capture-stopping'
      | 'capture-sign-in'
      | 'capture-connection-changed'
      | 'capture-invalid-request'
      | 'capture-already-active'
      | 'capture-expired'
      | 'capture-bootstrap-invalid',
    message: string,
  ) {
    super(message)
    this.reason = reason
  }
}

export interface CapturePreparation {
  /** Exact browser API base bound to the authenticated terminal connection. */
  publicBase: string
  terminalId?: string
  session: string
  port: number
  title?: string
  preview?: 'static'
  /** Browser-opened previews expire without traffic; CLI captures keep their owner lifetime. */
  idleTtlMs?: number
  onStop?(): void
  onEnded?(): void
}
export interface CaptureLease {
  id: string
  publicUrl: string
  ready(bootstrapUrl?: string): Promise<{ id: string; url: string }>
  close(): void
}
interface Capture extends CapturePreparation {
  id: string
  connection: Connection
  connectionKey: string
  publicUrl: URL
  path?: string
  lastActivity: number
  cookies: CaptureCookies
  /** What this capture serves right now: responses and upgraded sockets. */
  open: Set<ServerResponse | Duplex>
}
/** Where one browser request goes: a capture, and how that browser addresses it. */
interface Route {
  capture: Capture
  path: string
  publicUrl: URL
}
export interface CaptureOptions {
  onChange?(terminalId: string): void
}

/** Explicitly trusted commands, bound to a live connection/account lease.
 * Application cookies stay in a per-capture memory jar; ingress proxies may
 * strip all browser cookies. Applications retain their frame policy. This is not the
 * opaque preview sandbox: a same-origin captured application is trusted code.
 */
export class CaptureService {
  private readonly captures = new Map<string, Capture>()
  private closed = false
  private timer: ReturnType<typeof setInterval>
  private readonly store
  private readonly options

  constructor(store: Store, options: CaptureOptions = {}) {
    this.store = store
    this.options = options
    store.on('sessions', this.prune)
    store.on('change', this.prune)
    this.timer = setInterval(this.prune, 1000)
    this.timer.unref()
  }
  prepareCapture(connection: Connection, options: CapturePreparation): CaptureLease {
    if (this.closed)
      throw new CaptureError('capture-stopping', 'Canvas capture service is stopping')
    if (!this.store.access.hasSession(options.session))
      throw new CaptureError('capture-sign-in', 'Please sign in')
    const current = this.store.get<Connection>('connection', connection.id)
    const terminal = options.terminalId && this.store.directory.find(options.terminalId)
    const runtimeExists =
      options.terminalId === undefined ||
      (terminal && this.store.resolveRuntime(terminal.runtimeId)?.connection.id === connection.id)
    if (!current || !runtimeExists || connectionKey(current) !== connectionKey(connection))
      throw new CaptureError('capture-connection-changed', 'Connection changed')
    if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535)
      throw new CaptureError('capture-invalid-request', 'Capture port must be between 1 and 65535')
    if (options.terminalId && this.occupant(options.terminalId) !== undefined)
      throw new CaptureError(
        'capture-already-active',
        'This terminal already has a captured application; stop it before starting another',
      )
    const publicBase = new URL(normalizeCapturePublicBase(options.publicBase))
    const id = randomBytes(32).toString('base64url')
    const publicUrl = new URL(
      publicBase.pathname.replace(/\/$/u, '') + PREFIX + id + '/',
      publicBase,
    )
    const title = (options.title || 'Application').replace(/[\x00-\x1f\x7f]/gu, '').slice(0, 160)
    const capture: Capture = {
      ...options,
      title,
      id,
      connection: { ...connection },
      connectionKey: connectionKey(connection),
      publicUrl,
      cookies: new CaptureCookies(),
      open: new Set(),
      lastActivity: Date.now(),
    }
    this.captures.set(id, capture)
    return {
      id,
      publicUrl: publicUrl.href,
      ready: async (bootstrapUrl) => {
        if (!this.valid(capture)) throw new CaptureError('capture-expired', 'Capture expired')
        const url = this.bootstrap(capture, bootstrapUrl)
        // Only this capture's declared loopback service is ever reached.
        if (!this.valid(capture)) throw new CaptureError('capture-expired', 'Capture expired')
        capture.path = url.slice(capture.publicUrl.href.length - 1)
        capture.lastActivity = Date.now()
        if (capture.terminalId) this.options.onChange?.(capture.terminalId)
        return { id, url }
      },
      close: () => this.remove(capture),
    }
  }
  /** The title of the application a terminal shows or is starting. */
  occupant(terminalId: string): string | undefined {
    this.prune()
    return this.captures.values().find((capture) => capture.terminalId === terminalId)?.title
  }
  current(terminalId: string): CaptureDescriptor | null {
    const capture = this.captures
      .values()
      .find(
        (capture) =>
          capture.terminalId === terminalId && capture.path !== undefined && this.valid(capture),
      )
    return capture
      ? {
          id: capture.id,
          path: capture.path!,
          title: capture.title!,
          terminalId,
          ...(capture.preview ? { preview: capture.preview } : {}),
        }
      : null
  }
  private bootstrap(capture: Capture, value?: string): string {
    if (!value) return capture.publicUrl.href
    if (Buffer.byteLength(value) > 16384 || /[\x00-\x20\x7f]/u.test(value))
      throw new CaptureError('capture-bootstrap-invalid', 'Invalid application bootstrap URL')
    let url: URL
    try {
      url = new URL(value)
    } catch {
      throw new CaptureError('capture-bootstrap-invalid', 'Invalid application bootstrap URL')
    }
    if (url.username || url.password || !['http:', 'https:'].includes(url.protocol))
      throw new CaptureError('capture-bootstrap-invalid', 'Invalid application bootstrap URL')
    if (
      url.origin === capture.publicUrl.origin &&
      url.pathname.startsWith(capture.publicUrl.pathname)
    )
      return url.href
    if (
      url.protocol !== 'http:' ||
      !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      Number(url.port || 80) !== capture.port
    )
      throw new CaptureError(
        'capture-bootstrap-invalid',
        'Application bootstrap URL does not match the captured service',
      )
    return capture.publicUrl.href.replace(/\/$/u, '') + url.pathname + url.search + url.hash
  }
  private valid(capture: Capture): boolean {
    const connection = this.store.get<Connection>('connection', capture.connection.id)
    return (
      !this.closed &&
      this.captures.get(capture.id) === capture &&
      this.store.access.hasSession(capture.session) &&
      (capture.terminalId === undefined || !!this.store.directory.find(capture.terminalId)) &&
      !!connection &&
      connectionKey(connection) === capture.connectionKey
    )
  }
  private prune = () => {
    for (const capture of this.captures.values())
      if (
        !this.valid(capture) ||
        (capture.idleTtlMs && Date.now() - capture.lastActivity >= capture.idleTtlMs)
      )
        this.remove(capture)
  }
  private remove(capture: Capture) {
    if (!this.captures.delete(capture.id)) return
    for (const open of capture.open) open.destroy()
    capture.open.clear()
    capture.cookies.clear()
    capture.path = undefined
    if (capture.terminalId) this.options.onChange?.(capture.terminalId)
    capture.onEnded?.()
  }
  closeConnection(connectionId: string): void {
    for (const capture of this.captures.values())
      if (capture.connection.id === connectionId) this.remove(capture)
  }
  hasStaticPreview(id: string): boolean {
    const capture = this.captures.get(id)
    return (
      !!capture && capture.preview === 'static' && capture.path !== undefined && this.valid(capture)
    )
  }
  stop(id: string, session: string): boolean {
    const capture = this.captures.get(id)
    if (
      !capture ||
      !this.store.access.hasSession(session) ||
      (!capture.terminalId && capture.session !== session) ||
      !this.valid(capture)
    )
      return false
    capture.onStop?.()
    return true
  }
  close() {
    if (this.closed) return
    this.closed = true
    clearInterval(this.timer)
    this.store.off('sessions', this.prune)
    this.store.off('change', this.prune)
    for (const capture of this.captures.values()) this.remove(capture)
  }
  private route(request: IncomingMessage): Route | undefined {
    const url = new URL(request.url || '/', 'http://canvas.invalid')
    const match = /^\/api\/capture\/([A-Za-z0-9_-]{43})(\/.*)?$/u.exec(url.pathname)
    const capture = match && this.captures.get(match[1]!)
    if (!capture || capture.path === undefined || !this.valid(capture)) return
    let base: URL
    try {
      base = captureRequestBase(request)
    } catch {
      return
    }
    if (request.headers.origin && request.headers.origin !== base.origin) return
    capture.lastActivity = Date.now()
    return {
      capture,
      path: (match![2] || '/') + url.search,
      publicUrl: new URL(`api/capture/${capture.id}/`, base),
    }
  }
  /** The captured application, for one request; it is cut off when the capture ends. */
  private serve(
    request: IncomingMessage,
    open: ServerResponse | Duplex,
    route: Route,
  ): ProxyTarget {
    const { capture, path } = route
    capture.open.add(open)
    open.once('close', () => capture.open.delete(open))
    return {
      path,
      open: () =>
        machines().stream(capture.connection, {
          kind: 'url',
          host: '127.0.0.1',
          port: capture.port,
        }),
      requestHeaders: () => this.requestHeaders(request, route),
      responseHeaders: (headers) => this.responseHeaders(headers, route),
    }
  }
  private requestHeaders(
    request: IncomingMessage,
    { capture, path, publicUrl }: Route,
  ): OutgoingHttpHeaders {
    const headers = forwardedHeaders(request.headers)
    headers.host = publicUrl.host
    if (request.headers.origin) headers.origin = publicUrl.origin
    headers['x-forwarded-prefix'] = publicUrl.pathname.replace(/\/$/u, '')
    headers['x-forwarded-proto'] = publicUrl.protocol.slice(0, -1)
    const cookie = capture.cookies.header(path, publicUrl.protocol === 'https:')
    if (cookie) headers.cookie = cookie
    return headers
  }
  private responseHeaders(
    headers: IncomingHttpHeaders,
    { capture, path, publicUrl }: Route,
  ): OutgoingHttpHeaders {
    const result = returnedHeaders(headers)
    if (this.valid(capture))
      capture.cookies.remember(
        headers['set-cookie'] || [],
        path,
        [publicUrl, capture.publicUrl].map((url) => url.pathname.slice(0, -1)),
      )
    if (headers.location) {
      try {
        const upstream = new URL(`http://127.0.0.1:${capture.port}`)
        const location = new URL(headers.location, upstream.origin + path)
        const local =
          location.protocol === 'http:' &&
          ['127.0.0.1', 'localhost'].includes(location.hostname) &&
          Number(location.port || 80) === capture.port
        if (
          local ||
          location.origin === publicUrl.origin ||
          (location.origin === capture.publicUrl.origin &&
            location.pathname.startsWith(capture.publicUrl.pathname))
        ) {
          const mount = [publicUrl.pathname, capture.publicUrl.pathname].find((prefix) =>
            location.pathname.startsWith(prefix),
          )
          result.location =
            publicUrl.href.replace(/\/$/u, '') +
            (mount ? '/' + location.pathname.slice(mount.length) : location.pathname) +
            location.search +
            location.hash
        }
      } catch {
        delete result.location
      }
    }
    result['cache-control'] = 'no-store'
    // Other sites learn nothing. Under no-referrer the application's own forms would post
    // `Origin: null`, which is refused above.
    result['referrer-policy'] = 'same-origin'
    result['x-content-type-options'] = 'nosniff'
    return result
  }
  handle(request: IncomingMessage, response: ServerResponse): boolean {
    if (!request.url?.startsWith(PREFIX)) return false
    const route = this.route(request)
    if (!route || ['CONNECT', 'TRACE'].includes(request.method || '')) {
      response.writeHead(404).end(unavailable)
      return true
    }
    const { capture, publicUrl } = route
    const url = new URL(request.url, capture.publicUrl)
    const requestedMode = url.searchParams.get('canvas')
    const mode =
      capture.preview === 'static' && ['raw', 'download'].includes(requestedMode || '')
        ? requestedMode
        : null
    const pathname = url.pathname.slice(PREFIX.length + capture.id.length)
    let document = false
    try {
      document = /\.(?:md|markdown|mdown|mkdn?|mdx)$/iu.test(decodeURIComponent(pathname))
    } catch {
      response.writeHead(404).end(unavailable)
      return true
    }
    const browserNavigation =
      request.headers['sec-fetch-mode'] === 'navigate' ||
      (!request.headers['sec-fetch-mode'] && /\btext\/html\b/iu.test(request.headers.accept || ''))
    if (capture.preview === 'static' && document && !mode && browserNavigation) {
      const viewer = new URL(
        publicUrl.href.replace(/\/api\/capture\/([^/]+)\/$/u, '/api/document/$1/'),
      )
      viewer.searchParams.set('path', pathname)
      response
        .writeHead(302, {
          Location: viewer.href,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        })
        .end()
      return true
    }
    const served = this.serve(request, response, route)
    void proxyRequest(
      request,
      response,
      {
        ...served,
        responseHeaders: (incoming) => {
          const headers = served.responseHeaders(incoming)
          if (mode === 'raw') headers['content-type'] = 'text/plain; charset=utf-8'
          else if (mode === 'download') headers['content-disposition'] = 'attachment'
          if (mode) headers['content-security-policy'] = "default-src 'none'; sandbox"
          return headers
        },
      },
      unavailable,
    )
    return true
  }
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    if (!request.url?.startsWith(PREFIX)) return false
    const route = this.route(request)
    if (!route || request.headers.upgrade?.toLowerCase() !== 'websocket') {
      refuseUpgrade(socket, '404 Not Found')
      return true
    }
    void proxyUpgrade(socket, head, this.serve(request, socket, route))
    return true
  }
}

/** What a terminal's capture request is bound to. */
export interface CaptureRequestContext {
  connection: Connection
  terminalId: string
  session: string
  /** The browser API base of the channel that serves the window; none behind no known base. */
  publicBase?: string
}
const MAX_CAPTURE_LINE = 32 * 1024

/** Why a terminal some browser has open cannot show an application now. */
export function captureRefusal(
  captures: Pick<CaptureService, 'occupant'>,
  terminalId: string,
  publicBase: string | undefined,
): Refusal | undefined {
  if (!publicBase) return { reason: 'capture-address-unavailable' }
  const title = captures.occupant(terminalId)
  return title === undefined ? undefined : { reason: 'capture-already-active', title }
}

/**
 * Serves one `canvas capture` over the CLI's command socket, as newline-delimited JSON: the
 * header prepares a capture and is answered `prepared`; the CLI's one `ready` line starts it and
 * answered `ready`. Any refusal is `{ ok: false, reason }` and ends the socket; the capture ends
 * with it.
 */
export function serveCaptureRequest(
  captures: CaptureService,
  socket: Duplex,
  header: Record<string, unknown>,
  context: CaptureRequestContext,
): void {
  const refuse = (refusal: Refusal) => void socket.end(jsonLine({ ok: false, ...refusal }))
  const reject = (reason: string) => refuse({ reason })
  const send = (message: object) => socket.write(jsonLine(message))
  const { publicBase } = context
  const refused = captureRefusal(captures, context.terminalId, publicBase)
  if (refused) return refuse(refused)
  const port = Number(header.port)
  if (
    !Number.isInteger(header.port) ||
    port < 1 ||
    port > 65535 ||
    typeof header.title !== 'string' ||
    header.title.length > 120
  )
    return reject('capture-invalid-request')
  let lease: CaptureLease
  try {
    lease = captures.prepareCapture(context.connection, {
      terminalId: context.terminalId,
      session: context.session,
      publicBase: publicBase!,
      port,
      title: header.title,
      ...(header.preview === 'static' ? { preview: 'static' } : {}),
      onStop: () => {
        if (!socket.destroyed) send({ action: 'stop' })
      },
      onEnded: () => socket.destroy(),
    })
  } catch (error) {
    return reject(error instanceof CaptureError ? error.reason : 'capture-failed')
  }
  socket.once('close', () => lease.close())
  socket.once('end', () => {
    lease.close()
    socket.end()
  })
  const lines = new LineSplitter(MAX_CAPTURE_LINE)
  let ready = false
  socket.on('data', (chunk: Buffer) => {
    let complete: Buffer[], value
    try {
      complete = lines.push(chunk)
      if (!complete.length) return
      value = JSON.parse(complete[0]!.toString('utf8'))
    } catch {
      return void socket.destroy()
    }
    // One `ready`, alone, with nothing after it.
    if (
      ready ||
      complete.length > 1 ||
      lines.rest.length ||
      value?.action !== 'ready' ||
      value.port !== undefined
    )
      return void socket.destroy()
    ready = true
    lease
      .ready(typeof value.bootstrapUrl === 'string' ? value.bootstrapUrl : undefined)
      .then(() => {
        if (socket.destroyed) lease.close()
        else send({ ok: true, state: 'ready' })
      })
      .catch((error) => {
        lease.close()
        reject(error instanceof CaptureError ? error.reason : 'capture-failed')
      })
  })
  send({ ok: true, state: 'prepared', id: lease.id, publicUrl: lease.publicUrl })
  socket.resume()
}
