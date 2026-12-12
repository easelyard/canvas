import { randomBytes, randomUUID } from 'node:crypto'
import type { Duplex } from 'node:stream'
import { Writable, type Readable } from 'node:stream'
import type { TerminalChannel } from './terminal-channels.ts'
import {
  connectionKey,
  type FileAsset,
  type FileAssetContext,
  type FileOrigin,
  type Connection,
  type RuntimeConnection,
} from './state.ts'
import { paneAddress, type RuntimeResource } from './runtimes.ts'
import { directoryPath } from './directory-path.ts'
import { sanitizeEditorAuthority, type EditorAuthority } from '../shared/editor-target.ts'
import { webUrl, type OpenedUrl } from './url-forward.ts'
import { LineSplitter } from './lines.ts'

/** One request line may name 4096 files; the client's own limit is the real bound. */
const MAX_HEADER = 4 * 1024 * 1024
const HANDSHAKE_TIMEOUT = 30_000
const CONTEXT_TIMEOUT = 10_000
const STAGED_LIFETIME = 60 * 60_000
const rejected = Buffer.from('{"ok":false}\n')

type DownloadState = 'accepted' | 'transferring'
type DownloadReason =
  'cancelled' | 'timed-out' | 'disconnected' | 'invalid-transfer' | 'not-attached'
interface Upload {
  write(chunk: Buffer): Promise<void>
  complete(target: FileAssetContext): Promise<FileAsset & { temporary: boolean }>
  abort(): Promise<void>
}
export interface DownloadRecipient {
  socket: TerminalChannel
  sessionId: string
  isCurrent(): boolean
}

export interface OpenDownloadOptions {
  contextTimeoutMs?: number
  progressTimeoutMs?: number
  createUpload(metadata: { filename: string; size: number }): Promise<Upload>
  readTemporary(
    id: string,
    range?: { start: number; end: number },
  ): Promise<{ body: Readable; asset: FileAsset } | undefined>
  directoryAuthority?(connection: Connection): Promise<EditorAuthority>
  openUrl?(connection: Connection, url: string, sessionId: string): Promise<OpenedUrl> | OpenedUrl
  capture?(
    runtime: RuntimeConnection,
    windowId: string,
    header: Record<string, unknown>,
    socket: Duplex,
    recipient: DownloadRecipient,
  ): Promise<void>
  /** Serves `canvas assets` requests of a connection's terminals. */
  assets?(
    connection: Connection,
    runtimeId: string | undefined,
    window: { id: string; name: string } | undefined,
    header: Record<string, unknown>,
    socket: Duplex,
  ): Promise<void>
  /** Serves `canvas automation` requests of a connection's terminals. */
  automation?(
    runtime: RuntimeConnection,
    window: { id: string; name: string } | undefined,
    header: Record<string, unknown>,
    socket: Duplex,
  ): Promise<void>
  /** Why the connection's CLI settings refuse this kind of request, if they do. */
  refusal?(connection: Connection, kind: HelperRequest['kind']): string | undefined
  resources(runtime: RuntimeConnection): Promise<RuntimeResource>
  /** The runtimes a connection configures, to name the one a command came from. */
  runtimes(connectionId: string): RuntimeConnection[]
  /** The native sockets a runtime listens on, as the machine reports them. */
  sockets(runtime: RuntimeConnection): Promise<string[]>
  recipient(runtimeId: string, windowId: string): Promise<DownloadRecipient | undefined>
}

interface DownloadTicket {
  origin?: FileOrigin
  id: string
  sessionId: string
  socket: Duplex
  connectionId: string
  runtimeId: string
  windowId: string
  /** The connection's and window's names when the file was read, which its Asset records. */
  connectionName: string
  windowName: string
  filename: string
  size: number
  state: DownloadState
  transferred: number
  recipient: TerminalChannel
  lastProgressAt: number
  body?: Writable
  upload?: Upload
  timer?: ReturnType<typeof setTimeout>
  removeCloseListener: () => void
}

interface DirectoryTicket {
  kind: 'directory' | 'url'
  id: string
  connectionId: string
  runtimeId: string
  sessionId: string
  socket: Duplex
  recipient: TerminalChannel
  timer: ReturnType<typeof setTimeout>
  cleanup(): void
}

function jsonLine(value: unknown) {
  return Buffer.from(JSON.stringify(value) + '\n')
}

function safeFilename(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 255) return
  if (Buffer.from(value, 'utf8').toString('utf8') !== value) return
  if (value === '.' || value === '..' || /[/\\\x00-\x1f\x7f]/u.test(value)) return
  return value
}

/** What a helper asks for over the bridge, once its header is read and checked. */
type HelperRequest = { paneId: string } & (
  | { kind: 'capture' }
  | { kind: 'asset' }
  | { kind: 'automation' }
  | { kind: 'directory' | 'url'; path: string }
  | { kind: 'file'; filename: string; size: number; path?: string }
)
/** The helper's header as a request, or undefined for anything not exactly one. */
function helperRequest(
  header: Record<string, unknown>,
  nativeSocket: string,
): HelperRequest | undefined {
  const { paneId } = header
  // Assets and automation may come from outside any pane: they then belong to the connection alone.
  const runtimeBound = header.kind !== 'asset' && header.kind !== 'automation'
  if (
    header.version !== 1 ||
    (runtimeBound && header.nativeSocket !== nativeSocket) ||
    typeof paneId !== 'string' ||
    (!paneId && header.kind !== 'asset' && header.kind !== 'automation') ||
    paneId.length > 256
  )
    return
  try {
    switch (header.kind) {
      case 'capture':
        return { kind: 'capture', paneId }
      case 'asset':
        return { kind: 'asset', paneId }
      case 'automation':
        return { kind: 'automation', paneId }
      case 'directory':
      case 'url':
        if (header.size !== undefined || header.filename !== undefined) return
        return {
          kind: header.kind,
          paneId,
          path: header.kind === 'url' ? webUrl(header.url).href : directoryPath(header.path),
        }
      case 'file': {
        const filename = safeFilename(header.filename),
          size = header.size
        if (!filename || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return
        return {
          kind: 'file',
          paneId,
          filename,
          size,
          ...(header.path === undefined ? {} : { path: directoryPath(header.path) }),
        }
      }
    }
  } catch {
    // An unusable path or URL.
  }
}

function contentDisposition(
  filename: string,
  mode: 'attachment' | 'inline' = 'attachment',
): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/gu, '_')
  const encoded = encodeURIComponent(filename).replace(
    /[!'()*]/gu,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `${mode}; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

export class OpenDownloadService {
  private tickets = new Map<string, DownloadTicket>()
  private directories = new Map<string, DirectoryTicket>()
  private staged = new Map<
    string,
    { sessionId: string; assetId: string; timer: ReturnType<typeof setTimeout> }
  >()

  constructor(private readonly options: OpenDownloadOptions) {}

  /** Serves one command socket of a connection: a kind header, then the request's bytes. */
  serve(connection: Connection, socket: Duplex): void {
    // A CLI may leave mid-reply, as one refusing an existing destination does; its closed stream
    // reports that as an error, and every request here already checks for a destroyed socket.
    socket.on('error', (e) => console.error('SOCK error', (e as Error).message))
    const rawEnd = socket.end.bind(socket)
    socket.end = ((...args: Parameters<typeof rawEnd>) => { console.error('SOCK end called\n' + new Error().stack); return rawEnd(...args) }) as typeof socket.end
    const rawDestroy = socket.destroy.bind(socket)
    socket.destroy = ((...args: Parameters<typeof rawDestroy>) => { console.error('SOCK destroy called\n' + new Error().stack); return rawDestroy(...args) }) as typeof socket.destroy
    socket.on('end', () => console.error('SOCK end'))
    socket.on('close', () => console.error('SOCK close'))
    socket.pause()
    const handshake = setTimeout(() => socket.destroy(), HANDSHAKE_TIMEOUT)
    handshake.unref()
    const lines = new LineSplitter(MAX_HEADER)
    let headerReceived = false
    socket.once('end', () => {
      if (!headerReceived && !socket.destroyed) socket.end(rejected)
    })
    const readHeader = (chunk: Buffer) => {
      let complete: Buffer[]
      try {
        complete = lines.push(chunk)
      } catch {
        socket.destroy()
        return
      }
      if (!complete.length) return
      headerReceived = true
      clearTimeout(handshake)
      socket.off('data', readHeader)
      socket.pause()
      // The header alone: what follows is sent only after it is answered.
      if (complete.length > 1 || lines.rest.length) {
        socket.end(rejected)
        return
      }
      void this.acceptHeader(connection, socket, complete[0]!).catch(() => socket.destroy())
    }
    socket.on('data', readHeader)
    socket.resume()
  }

  /** The runtime a command names, by the native socket it reported itself at. */
  private async runtimeAt(connection: Connection, nativeSocket: string) {
    for (const runtime of this.options.runtimes(connection.id)) {
      const sockets = await this.options.sockets(runtime).catch(() => [] as string[])
      if (sockets.includes(nativeSocket)) return runtime
    }
  }

  /** The window a pane of the runtime names, when exactly one window holds it. */
  private async windowAt(runtime: RuntimeConnection, paneId: string) {
    if (!paneId) return undefined
    const resources = await this.options.resources(runtime).catch(() => undefined)
    if (!resources) return undefined
    const matches = resources.spaces
      .flatMap((space) => space.windows)
      .filter((window) => window.panes.some((pane) => paneAddress(runtime, pane) === paneId))
    return matches.length === 1 ? matches[0] : undefined
  }

  private async acceptHeader(connection: Connection, socket: Duplex, line: Buffer): Promise<void> {
    const refuse = (reason?: string) => {
      socket.end(reason ? jsonLine({ ok: false, reason }) : rejected)
    }
    let header: unknown
    try {
      header = JSON.parse(line.toString('utf8'))
    } catch {
      return refuse()
    }
    if (!header || typeof header !== 'object' || Array.isArray(header)) return refuse()
    const nativeSocket = (header as Record<string, unknown>).nativeSocket
    const runtime =
      typeof nativeSocket === 'string' && nativeSocket
        ? await this.runtimeAt(connection, nativeSocket).catch(() => undefined)
        : undefined
    const request = helperRequest(
      header as Record<string, unknown>,
      typeof nativeSocket === 'string' ? nativeSocket : '',
    )
    if (!request) { console.error('REFUSE header', JSON.stringify(header)); return refuse() }
    const refused = this.options.refusal?.(connection, request.kind)
    if (refused) { console.error('REFUSE settings', refused); return refuse(refused) }
    // Assets need no runtime and no pane: without one they belong to the connection alone.
    console.error('REQUEST', request.kind, 'runtime', runtime?.id, 'pane', request.paneId)
    if (request.kind === 'asset') {
      if (!this.options.assets) return refuse('asset-unavailable')
      const window = runtime ? await this.windowAt(runtime, request.paneId) : undefined
      if (request.paneId && runtime && !window) return refuse('pane-unavailable')
      return this.options.assets(
        connection,
        runtime?.id,
        window,
        header as Record<string, unknown>,
        socket,
      )
    }
    if (!runtime) { console.error('REFUSE no runtime for socket', nativeSocket); return refuse('pane-unavailable') }
    const matches = await this.windowAt(runtime, request.paneId)
    if (request.kind === 'automation') {
      if (!this.options.automation) return refuse('automation-unavailable')
      return this.options.automation(
        runtime,
        request.paneId ? matches : undefined,
        header as Record<string, unknown>,
        socket,
      )
    }
    if (!request.paneId) return refuse('pane-unavailable')
    const window = matches
    if (!window) return refuse('pane-unavailable')
    const recipient = await this.options.recipient(runtime.id, window.id).catch(() => undefined)
    if (socket.destroyed) return
    if (
      !recipient ||
      !recipient.isCurrent() ||
      recipient.socket.readyState !== 1 ||
      !recipient.sessionId
    )
      return refuse('not-attached')
    if (request.kind === 'capture') {
      if (!this.options.capture) return refuse('capture-unavailable')
      return this.options.capture(
        runtime,
        window.id,
        header as Record<string, unknown>,
        socket,
        recipient,
      )
    }
    if (request.kind !== 'file')
      return this.sendReference(connection, runtime, request.path, socket, recipient, request.kind)
    const { filename, size, path } = request,
      windowId = window.id
    const id = randomBytes(32).toString('base64url')
    const ticket: DownloadTicket = {
      id,
      sessionId: recipient.sessionId,
      socket,
      connectionId: connection.id,
      runtimeId: runtime.id,
      windowId,
      connectionName: connection.name,
      windowName: window.name,
      ...(path
        ? { origin: { connectionId: connection.id, sourceKey: connectionKey(connection), path } }
        : {}),
      filename,
      size,
      state: 'accepted',
      transferred: 0,
      recipient: recipient.socket,
      lastProgressAt: 0,
      removeCloseListener: () => {},
    }
    const onClose = () => { console.error('TICKET socket close'); this.finish(ticket, 'failed', 'disconnected') }
    socket.once('close', onClose)
    ticket.removeCloseListener = () => socket.off('close', onClose)
    this.tickets.set(id, ticket)
    // An open is always a temporary preview for the browser showing this terminal.
    ticket.state = 'accepted'
    this.deadline(ticket, this.options.progressTimeoutMs ?? 60_000, 'timed-out')
    void this.copy(ticket).catch(() => this.finish(ticket, 'failed', 'invalid-transfer'))
  }

  private async sendReference(
    connection: Connection,
    runtime: RuntimeConnection,
    path: string,
    socket: Duplex,
    recipient: DownloadRecipient,
    kind: 'directory' | 'url',
  ): Promise<void> {
    if (kind === 'directory' ? !this.options.directoryAuthority : !this.options.openUrl) {
      socket.end(
        jsonLine({ ok: false, reason: kind === 'url' ? 'url-unavailable' : 'editor-unavailable' }),
      )
      return
    }
    const id = randomBytes(32).toString('base64url')
    const onClose = () => this.finishDirectory(id, 'not-attached')
    const onData = () => this.finishDirectory(id, 'invalid-directory')
    const timer = setTimeout(
      () => this.finishDirectory(id, 'not-started'),
      this.options.contextTimeoutMs ?? CONTEXT_TIMEOUT,
    )
    timer.unref()
    const ticket: DirectoryTicket = {
      id,
      kind,
      connectionId: connection.id,
      runtimeId: runtime.id,
      sessionId: recipient.sessionId,
      socket,
      recipient: recipient.socket,
      timer,
      cleanup: () => {
        clearTimeout(timer)
        socket.off('close', onClose)
        socket.off('data', onData)
        recipient.socket.off('close', onClose)
      },
    }
    this.directories.set(id, ticket)
    socket.once('close', onClose)
    socket.once('data', onData)
    recipient.socket.once('close', onClose)
    socket.resume()
    try {
      const data =
        kind === 'directory'
          ? {
              type: 'open-directory',
              path,
              authority: sanitizeEditorAuthority(
                await this.options.directoryAuthority!(connection),
              ),
            }
          : {
              type: 'open-url',
              ...(await this.options.openUrl!(connection, path, recipient.sessionId)),
            }
      if (this.directories.get(id) !== ticket) return
      if (!recipient.isCurrent() || recipient.socket.readyState !== 1) {
        this.finishDirectory(id, 'not-attached')
        return
      }
      recipient.socket.send({ ...data, id })
    } catch {
      this.finishDirectory(id, kind === 'url' ? 'url-unavailable' : 'editor-unavailable')
    }
  }

  directoryReceived(id: string, socket: TerminalChannel, sessionId: string): boolean {
    return this.referenceReceived(id, socket, sessionId, 'directory')
  }
  urlReceived(id: string, socket: TerminalChannel, sessionId: string): boolean {
    return this.referenceReceived(id, socket, sessionId, 'url')
  }
  private referenceReceived(
    id: string,
    socket: TerminalChannel,
    sessionId: string,
    kind: 'directory' | 'url',
  ): boolean {
    const ticket = this.directories.get(id)
    if (
      !ticket ||
      ticket.kind !== kind ||
      ticket.recipient !== socket ||
      ticket.sessionId !== sessionId ||
      socket.readyState !== 1
    )
      return false
    this.finishDirectory(id)
    return true
  }

  private finishDirectory(id: string, reason?: string): void {
    const ticket = this.directories.get(id)
    if (!ticket) return
    this.directories.delete(id)
    ticket.cleanup()
    if (!ticket.socket.destroyed && !ticket.socket.writableEnded)
      ticket.socket.end(jsonLine(reason ? { ok: false, reason } : { ok: true }))
    const timer = setTimeout(() => ticket.socket.destroy(), 500)
    timer.unref()
    ticket.socket.once('close', () => clearTimeout(timer))
  }

  private deadline(ticket: DownloadTicket, milliseconds: number, reason: DownloadReason): void {
    clearTimeout(ticket.timer)
    ticket.timer = setTimeout(() => this.finish(ticket, 'failed', reason), milliseconds)
    ticket.timer.unref()
  }

  private finish(
    ticket: DownloadTicket,
    state: 'completed' | 'cancelled' | 'failed',
    reason?: DownloadReason,
  ): void {
    if (this.tickets.get(ticket.id) !== ticket) return
    this.tickets.delete(ticket.id)
    clearTimeout(ticket.timer)
    ticket.removeCloseListener()
    const socket = ticket.socket
    if (!socket.destroyed && !socket.writableEnded) {
      socket.end(
        jsonLine({
          ok: state === 'completed',
          state,
          transferred: ticket.transferred,
          size: ticket.size,
          ...(reason ? { reason } : {}),
        }),
      )
    }
    if (state !== 'completed') {
      ticket.body?.destroy(new Error(`File transfer ${reason || 'failed'}`))
      void ticket.upload?.abort().catch(() => {})
      // Deliver the rejection even while the peer is blocked sending, then
      // release a peer which does not read it. Never leave a paused socket open.
      const destroy = setTimeout(() => socket.destroy(), 500)
      destroy.unref()
      socket.once('close', () => clearTimeout(destroy))
    }
  }

  private cancelTicket(id: string): void {
    const ticket = this.tickets.get(id)
    if (ticket) this.finish(ticket, 'cancelled', 'cancelled')
  }

  private async copy(ticket: DownloadTicket): Promise<void> {
    ticket.upload = await this.options.createUpload({
      filename: ticket.filename,
      size: ticket.size,
    })
    if (this.tickets.get(ticket.id) !== ticket) {
      await ticket.upload.abort()
      return
    }
    const socket = ticket.socket
    ticket.state = 'transferring'
    const upload = ticket.upload
    let received = 0
    const body = (ticket.body = new Writable({
      write: (chunk: Buffer, _encoding, callback) => {
        received += chunk.length
        if (received > ticket.size) {
          callback(new Error('File transfer exceeded declared length'))
          return
        }
        void upload.write(chunk).then(
          () => {
            if (this.tickets.get(ticket.id) !== ticket) {
              callback(new Error('File transfer cancelled'))
              return
            }
            ticket.transferred = received
            this.deadline(ticket, this.options.progressTimeoutMs ?? 60_000, 'timed-out')
            const now = Date.now()
            if (now - ticket.lastProgressAt >= 100) {
              ticket.lastProgressAt = now
              if (!socket.destroyed)
                socket.write(
                  jsonLine({ state: 'transferring', transferred: received, size: ticket.size }),
                )
            }
            callback()
          },
          (error) => callback(error),
        )
      },
      final: (callback) => {
        if (received !== ticket.size) {
          callback(new Error('File transfer ended before declared length'))
          return
        }
        const complete = async () => {
          const asset = await upload.complete({
            staged: {
              kind: 'cli',
              runtimeId: ticket.runtimeId,
              windowId: ticket.windowId,
              connection: ticket.connectionName,
              window: ticket.windowName,
            },
            ...(ticket.origin ? { origin: ticket.origin } : {}),
          })
          if (this.tickets.get(ticket.id) !== ticket) {
            callback(new Error('File transfer cancelled'))
            return
          }
          this.registerStaged(asset.id, ticket.sessionId, ticket.id)
          // Success means the server has committed the complete file. Browser
          // download speed, save-dialog choices and HTTP aborts are independent.
          this.finish(ticket, 'completed')
          if (ticket.recipient.readyState === 1) {
            try {
              ticket.recipient.send({
                type: 'download',
                id: ticket.id,
                url: `/api/downloads/${ticket.id}`,
                filename: ticket.filename,
                size: ticket.size,
                mime: asset.mime,
                sourcePreview: asset.sourcePreview,
              })
            } catch {}
          }
          callback()
        }
        void complete().catch((error) => callback(error))
      },
    }))
    const onError = (error: Error) => body.destroy(error)
    const onClose = () => {
      if (!socket.readableEnded) body.destroy(new Error('File transfer connection closed'))
    }
    socket.once('error', onError)
    socket.once('close', onClose)
    body.once('error', () => this.finish(ticket, 'failed', 'invalid-transfer'))
    body.once('close', () => {
      socket.off('error', onError)
      socket.off('close', onClose)
    })
    console.error('TICKET transferring write')
    socket.write(jsonLine({ ok: true, state: 'transferring', transferred: 0, size: ticket.size }))
    socket.pipe(body)
  }

  registerStaged(assetId: string, sessionId: string, id: string = randomUUID()): string {
    const timer = setTimeout(() => this.staged.delete(id), STAGED_LIFETIME)
    timer.unref()
    this.staged.set(id, { sessionId, assetId, timer })
    return id
  }

  stagedAssetId(ticketId: string, sessionId: string): string | undefined {
    const staged = this.staged.get(ticketId)
    return staged?.sessionId === sessionId ? staged.assetId : undefined
  }

  async open(
    ticketId: string,
    sessionId: string,
  ): Promise<
    | {
        body: Readable
        headers: Record<string, string>
        previewHeaders?: Record<string, string>
        readRange(start: number, end: number): Promise<Readable | undefined>
      }
    | undefined
  > {
    const staged = this.staged.get(ticketId)
    if (!staged || staged.sessionId !== sessionId) return
    const file = await this.options.readTemporary(staged.assetId)
    if (!file) {
      clearTimeout(staged.timer)
      this.staged.delete(ticketId)
      return
    }
    const headers = {
      'Cache-Control': 'private, no-store',
      'Content-Disposition': contentDisposition(file.asset.filename),
      'Content-Length': String(file.asset.size),
      'Content-Type': 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
    }
    // Use the staged asset MIME; preview rendering belongs to the browser.
    // The ticket stays bound to its owner.
    const previewHeaders = {
      ...headers,
      'Content-Type': file.asset.mime,
      'Content-Disposition': contentDisposition(file.asset.filename, 'inline'),
      'Content-Security-Policy':
        file.asset.mime === 'application/pdf'
          ? "default-src 'none'; frame-ancestors 'self'"
          : "default-src 'none'; sandbox; frame-ancestors 'self'",
    }
    return {
      body: file.body,
      headers,
      previewHeaders,
      readRange: async (start, end) => {
        if (this.staged.get(ticketId) !== staged || staged.sessionId !== sessionId) return
        return (await this.options.readTemporary(staged.assetId, { start, end }))?.body
      },
    }
  }

  /** A connection is gone: what waits on its machine ends. */
  closeConnection(connectionId: string): void {
    for (const [id, ticket] of this.tickets)
      if (ticket.connectionId === connectionId) this.cancelTicket(id)
    for (const [id, ticket] of this.directories)
      if (ticket.connectionId === connectionId) this.finishDirectory(id, 'not-attached')
  }

  async closeAll(): Promise<void> {
    for (const id of this.tickets.keys()) this.cancelTicket(id)
    for (const id of this.directories.keys()) this.finishDirectory(id, 'not-attached')
    for (const staged of this.staged.values()) clearTimeout(staged.timer)
    this.staged.clear()
  }
}
