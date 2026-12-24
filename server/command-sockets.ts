// The sockets of the CLI's short commands: `canvas open`, `capture`, `assets` and `automation`, run
// in a terminal of a paired machine. A command sends one header line; this decides whether its
// connection allows it and which window it comes from, and hands the socket to what serves it.
import type { Duplex } from 'node:stream'
import { z } from 'zod'
import { isNamedPipe } from '../shared/socket-path.ts'
import { safeFilename, type AssetStore } from './assets.ts'
import type { AutomationService } from './automation/service.ts'
import type { BrowserSockets } from './browser-sockets.ts'
import { serveCaptureRequest, type CaptureService } from './capture.ts'
import { serveUpload } from './automation/upload.ts'
import { serveAssetRequest } from './cli-assets.ts'
import { cliRefusal, cliSettingsOf } from './cli-permissions.ts'
import { directoryPath } from './directory-path.ts'
import type { DownloadService } from './downloads.ts'
import { jsonLine, LineSplitter } from './lines.ts'
import type { Connection, Runtime, RuntimeConnection } from './model.ts'
import type { ReferenceService } from './references.ts'
import type { RuntimeSnapshot } from './runtime.ts'
import { paneAddress, topology } from './runtimes.ts'
import type { Store } from './state.ts'
import { webUrl } from './url-forward.ts'

/** One request line may name 4096 files; the client's own limit is the real bound. */
export const MAX_HEADER = 4 * 1024 * 1024
const HANDSHAKE_TIMEOUT = 30_000

const version = z.literal(1)
const path = z.string().transform(directoryPath)
/** These belong to a window: the pane of the runtime listening at `nativeSocket`. */
const inPane = { version, paneId: z.string().min(1).max(256), nativeSocket: z.string() }
const requestSchema = z.discriminatedUnion('kind', [
  // These may come from outside any pane: they then belong to the connection alone.
  z.object({
    kind: z.enum(['asset', 'automation']),
    version,
    paneId: z.string().max(256),
    nativeSocket: z.string().optional(),
  }),
  z.object({ kind: z.literal('capture'), ...inPane }),
  z.object({ kind: z.literal('directory'), ...inPane, path }),
  z.object({
    kind: z.literal('url'),
    ...inPane,
    url: z.string().transform((value) => webUrl(value).href),
  }),
  z.object({
    kind: z.literal('file'),
    ...inPane,
    filename: z.string().transform(safeFilename),
    size: z.number().int().nonnegative(),
    path: path.optional(),
  }),
])

/** A header as a request; undefined for anything that is not exactly one. */
function requestOf(header: unknown) {
  try {
    return requestSchema.parse(header)
  } catch {
    return undefined
  }
}

export interface CommandServices {
  store: Store
  assets: AssetStore
  automation: Pick<AutomationService, 'serve' | 'authorizeAsset'>
  captures: CaptureService
  downloads: DownloadService
  references: ReferenceService
  browsers: Pick<BrowserSockets, 'recipient'>
  snapshot(runtime: RuntimeConnection): Promise<RuntimeSnapshot>
  /** The native sockets a runtime listens on, as the machine reports them. */
  runtimeSockets(runtime: RuntimeConnection): Promise<string[]>
}

export class CommandSockets {
  private readonly services

  constructor(services: CommandServices) {
    this.services = services
  }

  /** Serves one command socket of a connection: a header line, then the request's bytes. */
  serve(connection: Connection, socket: Duplex): void {
    // A CLI may leave mid-reply, as one refusing an existing destination does; its closed stream
    // reports that as an error, and every request here already checks for a destroyed socket.
    socket.on('error', () => {})
    const handshake = setTimeout(() => socket.destroy(), HANDSHAKE_TIMEOUT)
    handshake.unref()
    const lines = new LineSplitter(MAX_HEADER)
    const refuse = () => void socket.end(jsonLine({ ok: false }))
    const readHeader = (chunk: Buffer) => {
      let complete: Buffer[]
      try {
        complete = lines.push(chunk)
      } catch {
        socket.destroy()
        return
      }
      if (!complete.length) return
      clearTimeout(handshake)
      socket.off('data', readHeader)
      socket.off('end', refuse)
      socket.pause()
      // The header alone: what follows is sent only after it is answered.
      if (complete.length > 1 || lines.rest.length) return refuse()
      void this.accept(connection, socket, complete[0]!).catch(() => socket.destroy())
    }
    socket.once('end', refuse)
    socket.on('data', readHeader)
  }

  private async accept(connection: Connection, socket: Duplex, line: Buffer): Promise<void> {
    const { store, assets, automation, browsers, captures, downloads, references } = this.services
    const refuse = (reason?: string) => void socket.end(jsonLine({ ok: false, reason }))
    let header: Record<string, unknown>
    try {
      header = JSON.parse(line.toString('utf8'))
    } catch {
      return refuse()
    }
    const request = requestOf(header)
    if (!request) return refuse()
    const refused = cliRefusal(cliSettingsOf(store, connection), request.kind)
    if (refused) return refuse(refused)
    const { paneId, nativeSocket } = request
    const runtime = nativeSocket ? await this.runtimeAt(connection, nativeSocket) : undefined
    const window = runtime ? await this.windowAt(runtime, paneId) : undefined
    if (request.kind === 'asset') {
      // Assets need no window, but herdr knows every pane a command can come from.
      if (window === null || (runtime?.runtime === 'herdr' && paneId && !window))
        return refuse('pane-unavailable')
      return serveAssetRequest(
        { store, files: assets, connection, runtimeId: runtime?.id, window, automation },
        header,
        socket,
      )
    }
    if (request.kind === 'automation' && header.action === 'upload')
      return serveUpload(store, connection, window?.id, header, socket)
    if (!runtime) return refuse('pane-unavailable')
    if (request.kind === 'automation') {
      if (window === null && header.action === 'start') return refuse('pane-unavailable')
      return automation.serve(runtime, window ?? undefined, header, socket)
    }
    if (!window) return refuse('pane-unavailable')
    const recipient = await browsers.recipient(window.id)
    if (socket.destroyed) return
    if (!recipient?.isCurrent()) return refuse('not-attached')
    switch (request.kind) {
      case 'capture':
        return serveCaptureRequest(captures, socket, header, {
          connection,
          terminalId: window.id,
          session: recipient.session,
          publicBase: recipient.captureBase,
        })
      case 'directory':
        return references.send(connection, 'directory', request.path, socket, recipient)
      case 'url':
        return references.send(connection, 'url', request.url, socket, recipient)
      case 'file':
        return downloads.receive(
          connection,
          { ...request, runtimeId: runtime.id, window },
          socket,
          recipient,
        )
    }
  }

  /** The runtime a command names, by the native socket it reported itself at. */
  private async runtimeAt(connection: Connection, nativeSocket: string) {
    const { store, runtimeSockets } = this.services
    const key = (socket: string) => (isNamedPipe(socket) ? socket.toLowerCase() : socket)
    const matches: RuntimeConnection[] = []
    for (const { id, connectionId } of store.list<Runtime>('runtime')) {
      if (connectionId !== connection.id) continue
      const runtime = store.resolveRuntime(id)?.runtime
      const sockets = runtime ? await runtimeSockets(runtime).catch(() => []) : []
      if (sockets.some((socket) => key(socket) === key(nativeSocket))) matches.push(runtime!)
    }
    // Runtimes sharing a socket are the same server twice: neither is the one the command meant.
    return matches.length === 1 ? matches[0] : undefined
  }

  /** The window a pane is in: undefined for none, null when the runtime cannot say which. */
  private async windowAt(runtime: RuntimeConnection, paneId: string) {
    if (!paneId) return undefined
    const { store, snapshot } = this.services
    const listing = topology(store, runtime, await snapshot(runtime))
    if (listing.status !== 'online') return null
    const matches = listing.spaces
      .flatMap((space) => space.terminals)
      .filter((window) => window.panes.some((pane) => paneAddress(runtime, pane) === paneId))
    return matches.length > 1 ? null : matches[0]
  }
}
