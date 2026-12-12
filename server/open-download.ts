import { createServer, type Server, type Socket } from 'node:net'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, open, readFile, rm, unlink } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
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

const MAX_HEADER = 16 * 1024
const MAX_TRANSFERS_PER_SOURCE = 4
/** Automation requests wait on people and programs, in slots of their own. */
const MAX_AUTOMATION_PER_SOURCE = 32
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
export interface PreparedOpenBridge {
  nativeSocket: string
  remoteSocket?: string
  cleanup(): Promise<void>
}

export interface DownloadRecipient {
  socket: TerminalChannel
  sessionId: string
  isCurrent(): boolean
}

export interface OpenDownloadOptions {
  registryDirectory?: string
  socketDirectory?: string
  idleTimeoutMs?: number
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
    socket: Socket,
    recipient: DownloadRecipient,
  ): Promise<void>
  /** Serves `canvas assets` requests of a connection's terminals. */
  assets?(
    connection: Connection,
    runtimeId: string,
    window: { id: string; name: string } | undefined,
    header: Record<string, unknown>,
    socket: Socket,
  ): Promise<void>
  /** Serves `canvas automation` requests of a connection's terminals. */
  automation?(
    runtime: RuntimeConnection,
    window: { id: string; name: string } | undefined,
    header: Record<string, unknown>,
    socket: Socket,
  ): Promise<void>
  /** Why the connection's CLI settings refuse this kind of request, if they do. */
  refusal?(connection: Connection, kind: HelperRequest['kind']): string | undefined
  prepare(runtime: RuntimeConnection, localSocket: string): Promise<PreparedOpenBridge>
  publishRemote?(runtime: RuntimeConnection, record: RegistryRecord): Promise<() => Promise<void>>
  /** Deploys the CLI on the connection; the bridge record names it so any `canvas` can hand off. */
  deployCli(connection: Connection): Promise<{ node: string; payload: string }>
  resources(runtime: RuntimeConnection): Promise<RuntimeResource>
  recipient(runtimeId: string, windowId: string): Promise<DownloadRecipient | undefined>
}

interface RegistryRecord {
  version: 2
  nativeSocket: string
  socket: string
  secret: string
  node: string
  payload: string
}

interface Bridge {
  connection: Connection
  runtime: RuntimeConnection
  record: RegistryRecord
  root: string
  server: Server
  sockets: Set<Socket>
  /** The sockets of automation requests, which the transfer limit leaves out. */
  automation: Set<Socket>
  cleanupRuntime: () => Promise<void>
  cleanupRegistry: () => Promise<void>
  signature: string
}

/** One connection's bridge: who uses it, and the bridge itself, started and closed in turn. */
interface SourceBridge {
  connectionId: string
  runtimeId: string
  users: number
  idle?: ReturnType<typeof setTimeout>
  bridge?: Bridge
  /** The start or close running now; the next waits for it. */
  changing: Promise<void>
  /** A start for this connection, which another caller for it joins. */
  starting?: { signature: string; promise: Promise<void> }
}

interface DownloadTicket {
  origin?: FileOrigin
  id: string
  sessionId: string
  socket: Socket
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
  releaseSource: () => void
  timer?: ReturnType<typeof setTimeout>
  removeCloseListener: () => void
}

interface DirectoryTicket {
  kind: 'directory' | 'url'
  id: string
  connectionId: string
  runtimeId: string
  sessionId: string
  socket: Socket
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
  secret: string,
  nativeSocket?: string,
): HelperRequest | undefined {
  const given = Buffer.from(typeof header.secret === 'string' ? header.secret : ''),
    expected = Buffer.from(secret)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return
  const { paneId } = header
  // Assets and automation may come from outside any pane: they then belong to the connection alone.
  if (
    header.version !== 1 ||
    header.nativeSocket !== nativeSocket ||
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
  private runtimes = new Map<string, SourceBridge>()
  private tickets = new Map<string, DownloadTicket>()
  private directories = new Map<string, DirectoryTicket>()
  private staged = new Map<
    string,
    { sessionId: string; assetId: string; timer: ReturnType<typeof setTimeout> }
  >()
  private stopping = false
  private readonly registryDirectory: string
  private readonly socketDirectory: string

  constructor(private readonly options: OpenDownloadOptions) {
    this.registryDirectory =
      options.registryDirectory ?? join(homedir(), '.local/state/canvas/bridges')
    this.socketDirectory = options.socketDirectory ?? tmpdir()
  }

  private runtime(runtimeId: string, connectionId: string) {
    let entry = this.runtimes.get(runtimeId)
    if (!entry)
      this.runtimes.set(
        runtimeId,
        (entry = { connectionId, runtimeId, users: 0, changing: Promise.resolve() }),
      )
    return entry
  }
  /** Runs a start or close of a Runtime bridge after the one before it. */
  private change(entry: SourceBridge, action: () => Promise<void>) {
    const next = entry.changing.then(action)
    entry.changing = next.catch(() => {})
    return next
  }

  /** A browser or a transfer uses a Runtime bridge until the returned release. */
  retainRuntime(runtimeId: string, connectionId: string): () => void {
    const entry = this.runtime(runtimeId, connectionId)
    clearTimeout(entry.idle)
    entry.users++
    let released = false
    return () => {
      if (released) return
      released = true
      if (--entry.users || this.stopping) return
      entry.idle = setTimeout(() => {
        if (!entry.users) void this.closeRuntime(runtimeId)
      }, this.options.idleTimeoutMs ?? 20_000)
      entry.idle.unref()
    }
  }

  async ensureRuntime(connection: Connection, runtime: RuntimeConnection): Promise<void> {
    if (this.stopping) throw new Error('File transfer service is stopping')
    const entry = this.runtime(runtime.id, connection.id),
      signature = connectionKey(runtime)
    if (entry.starting?.signature === signature) return await entry.starting.promise
    const promise = this.change(entry, async () => {
      if (entry.bridge?.signature === signature) return
      if (entry.bridge) await this.closeBridge(entry.bridge)
      await this.startSource(entry, connection, runtime, signature)
    })
    const starting = (entry.starting = { signature, promise })
    try {
      await promise
    } finally {
      if (entry.starting === starting) entry.starting = undefined
    }
  }

  private async startSource(
    entry: SourceBridge,
    connection: Connection,
    runtime: RuntimeConnection,
    signature: string,
  ) {
    const cli = await this.options.deployCli(connection)

    const root = await mkdtemp(join(this.socketDirectory, 'cv-open-'))
    await chmod(root, 0o700)
    const localSocket = join(root, 'bridge.sock')
    const secret = randomBytes(32).toString('base64url')
    const sockets = new Set<Socket>()
    let prepared: PreparedOpenBridge | undefined
    let cleanupRegistry = async () => {}
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
      socket.on('error', () => socket.destroy())
      this.accept(connection, runtime, secret, socket)
    })
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(localSocket, resolve)
      })
      await chmod(localSocket, 0o600)
      prepared = await this.options.prepare(runtime, localSocket)
      const record: RegistryRecord = {
        version: 2,
        nativeSocket: prepared.nativeSocket,
        socket: connection.transport === 'ssh' ? prepared.remoteSocket! : localSocket,
        secret,
        node: cli.node,
        payload: cli.payload,
      }
      if (!record.socket || !record.nativeSocket.startsWith('/'))
        throw new Error('Native terminal file bridge could not be identified')
      const bridge: Bridge = {
        connection,
        runtime,
        record,
        root,
        server,
        sockets,
        automation: new Set(),
        cleanupRuntime: prepared.cleanup,
        cleanupRegistry: async () => {},
        signature,
      }
      entry.bridge = bridge
      if (connection.transport === 'ssh') {
        if (!this.options.publishRemote)
          throw new Error('Remote file bridge registry is unavailable')
        bridge.cleanupRegistry = cleanupRegistry = await this.options.publishRemote(runtime, record)
      } else bridge.cleanupRegistry = cleanupRegistry = await this.publishLocal(record)
    } catch (error) {
      if (entry.bridge?.root === root) entry.bridge = undefined
      await cleanupRegistry().catch(() => {})
      if (prepared) await prepared.cleanup().catch(() => {})
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve())).catch(() => {})
      await rm(root, { recursive: true, force: true })
      throw error
    }
  }

  private async publishLocal(record: RegistryRecord): Promise<() => Promise<void>> {
    await mkdir(this.registryDirectory, { recursive: true, mode: 0o700 })
    const directory = await lstat(this.registryDirectory)
    const uid = typeof process.getuid === 'function' ? process.getuid() : directory.uid
    if (
      !directory.isDirectory() ||
      directory.isSymbolicLink() ||
      (directory.mode & 0o777) !== 0o700 ||
      directory.uid !== uid
    )
      throw new Error('Canvas helper registry permissions are unsafe')
    const filename = join(this.registryDirectory, `${randomUUID()}.json`)
    const handle = await open(filename, 'wx', 0o600)
    try {
      await handle.writeFile(JSON.stringify(record))
      await handle.sync()
    } finally {
      await handle.close()
    }
    return async () => {
      try {
        if ((await readFile(filename, 'utf8')) === JSON.stringify(record)) await unlink(filename)
      } catch {}
    }
  }

  private accept(
    connection: Connection,
    runtime: RuntimeConnection,
    secret: string,
    socket: Socket,
  ): void {
    socket.pause()
    socket.setTimeout(HANDSHAKE_TIMEOUT, () => socket.destroy())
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
      socket.off('data', readHeader)
      socket.pause()
      // The header alone: what follows is sent only after it is answered.
      if (complete.length > 1 || lines.rest.length) {
        socket.end(rejected)
        return
      }
      void this.acceptHeader(connection, runtime, secret, socket, complete[0]!).catch(() =>
        socket.destroy(),
      )
    }
    socket.on('data', readHeader)
    socket.resume()
  }

  private async acceptHeader(
    connection: Connection,
    runtime: RuntimeConnection,
    secret: string,
    socket: Socket,
    line: Buffer,
  ): Promise<void> {
    const refuse = (reason?: string) => {
      socket.end(reason ? jsonLine({ ok: false, reason }) : rejected)
    }
    let header: unknown
    try {
      header = JSON.parse(line.toString('utf8'))
    } catch {
      return refuse()
    }
    const request =
      header && typeof header === 'object' && !Array.isArray(header)
        ? helperRequest(
            header as Record<string, unknown>,
            secret,
            this.runtimes.get(runtime.id)?.bridge?.record.nativeSocket,
          )
        : undefined
    if (!request) return refuse()
    const bridge = this.runtimes.get(runtime.id)?.bridge
    if (!bridge || bridge.connection !== connection || bridge.runtime.id !== runtime.id)
      return refuse()
    // A session waiting on its workers never takes the slots of the connection's other commands.
    if (request.kind === 'automation') {
      if (bridge.automation.size >= MAX_AUTOMATION_PER_SOURCE) return refuse('automation-busy')
      bridge.automation.add(socket)
      socket.once('close', () => bridge.automation.delete(socket))
    } else if (bridge.sockets.size - bridge.automation.size > MAX_TRANSFERS_PER_SOURCE)
      return refuse()
    const refused = this.options.refusal?.(connection, request.kind)
    if (refused) return refuse(refused)
    // Only a pane is looked for among the windows: a request from outside any pane names none.
    let matches: RuntimeResource['spaces'][number]['windows'] = []
    if (request.paneId) {
      let resources: RuntimeResource
      try {
        resources = await this.options.resources(runtime)
      } catch {
        return refuse()
      }
      matches = resources.spaces
        .flatMap((space) => space.windows)
        .filter((window) =>
          window.panes.some((pane) => paneAddress(runtime, pane) === request.paneId),
        )
    }
    // Assets and automation need no browser; a pane Canvas cannot name leaves only its connection.
    if (request.kind === 'asset') {
      if (!this.options.assets) return refuse('asset-unavailable')
      socket.once('close', this.retainRuntime(runtime.id, connection.id))
      return this.options.assets(
        connection,
        runtime.id,
        matches.length === 1 ? matches[0] : undefined,
        header as Record<string, unknown>,
        socket,
      )
    }
    if (request.kind === 'automation') {
      if (!this.options.automation) return refuse('automation-unavailable')
      socket.once('close', this.retainRuntime(runtime.id, connection.id))
      return this.options.automation(
        runtime,
        matches.length === 1 ? matches[0] : undefined,
        header as Record<string, unknown>,
        socket,
      )
    }
    if (matches.length !== 1) return refuse('pane-unavailable')
    const [window] = matches as [(typeof matches)[number]]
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
      socket.once('close', this.retainRuntime(runtime.id, connection.id))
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
      releaseSource: this.retainRuntime(runtime.id, connection.id),
      removeCloseListener: () => {},
    }
    const onClose = () => this.finish(ticket, 'failed', 'disconnected')
    socket.once('close', onClose)
    ticket.removeCloseListener = () => socket.off('close', onClose)
    this.tickets.set(id, ticket)
    socket.setTimeout(0)
    // An open is always a temporary preview for the browser showing this terminal.
    ticket.state = 'accepted'
    this.deadline(ticket, this.options.progressTimeoutMs ?? 60_000, 'timed-out')
    void this.copy(ticket).catch(() => this.finish(ticket, 'failed', 'invalid-transfer'))
  }

  private async sendReference(
    connection: Connection,
    runtime: RuntimeConnection,
    path: string,
    socket: Socket,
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
    const release = this.retainRuntime(runtime.id, connection.id)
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
        release()
      },
    }
    this.directories.set(id, ticket)
    socket.once('close', onClose)
    socket.once('data', onData)
    recipient.socket.once('close', onClose)
    socket.setTimeout(0)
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
    ticket.releaseSource()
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

  async closeRuntime(runtimeId: string): Promise<void> {
    const entry = this.runtimes.get(runtimeId)
    if (!entry) return
    clearTimeout(entry.idle)
    await this.change(entry, async () => {
      if (entry.bridge) await this.closeBridge(entry.bridge)
    })
    if (!entry.users && !entry.bridge && this.runtimes.get(runtimeId) === entry)
      this.runtimes.delete(runtimeId)
  }

  async closeConnection(connectionId: string): Promise<void> {
    await Promise.all(
      [...this.runtimes.values()]
        .filter((entry) => entry.connectionId === connectionId)
        .map((entry) => this.closeRuntime(entry.runtimeId)),
    )
  }

  private async closeBridge(bridge: Bridge): Promise<void> {
    const { id: runtimeId } = bridge.runtime,
      entry = this.runtimes.get(runtimeId)
    if (entry?.bridge === bridge) entry.bridge = undefined
    for (const [id, ticket] of this.tickets)
      if (ticket.runtimeId === runtimeId) this.cancelTicket(id)
    for (const [id, ticket] of this.directories)
      if (ticket.runtimeId === runtimeId) this.finishDirectory(id, 'not-attached')
    for (const socket of bridge.sockets) socket.destroy()
    await bridge.cleanupRegistry().catch(() => {})
    await bridge.cleanupRuntime().catch(() => {})
    await new Promise<void>((resolve) => bridge.server.close(() => resolve()))
    await rm(bridge.root, { recursive: true, force: true })
  }

  async closeAll(): Promise<void> {
    this.stopping = true
    for (const entry of this.runtimes.values()) entry.users = 0
    await Promise.all([...this.runtimes.keys()].map((id) => this.closeRuntime(id)))
    for (const id of this.tickets.keys()) this.cancelTicket(id)
    for (const id of this.directories.keys()) this.finishDirectory(id, 'not-attached')
    for (const staged of this.staged.values()) clearTimeout(staged.timer)
    this.staged.clear()
  }
}
