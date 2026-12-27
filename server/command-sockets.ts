// The sockets of the CLI's short commands: `canvas open`, `capture`, `assets`, `automation` and
// `doctor`, run on a paired machine. A command sends one header line; this decides whether its
// connection allows it and which window it comes from, and hands the socket to what serves it.
import type { Duplex } from 'node:stream'
import { z } from 'zod'
import type { DoctorReport, Refusal } from '../shared/doctor.ts'
import { safeFilename, type AssetStore } from './assets.ts'
import type { AutomationService } from './automation/service.ts'
import type { BrowserSockets } from './browser-sockets.ts'
import { buildInfo } from './build-info.ts'
import { captureRefusal, serveCaptureRequest, type CaptureService } from './capture.ts'
import { serveAssetRequest } from './cli-assets.ts'
import { cliRefusal, cliSettingsOf } from './cli-permissions.ts'
import { commandOrigin, type OriginServices } from './command-origin.ts'
import { directoryPath } from './directory-path.ts'
import type { DownloadService } from './downloads.ts'
import { jsonLine, LineSplitter } from './lines.ts'
import type { Connection, RuntimeConnection } from './model.ts'
import type { ReferenceService } from './references.ts'
import type { RuntimeSnapshot } from './runtime.ts'
import { webUrl } from './url-forward.ts'

/** One request line may name 4096 files; the client's own limit is the real bound. */
export const MAX_HEADER = 4 * 1024 * 1024
const HANDSHAKE_TIMEOUT = 30_000

const path = z.string().transform(directoryPath)
/** Where a command says it comes from; only Assets and automation may come from no terminal. */
const origin = {
  version: z.literal(1),
  terminalId: z.string().optional(),
  paneId: z.string().max(256).default(''),
  nativeSocket: z.string().optional(),
}
const requestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(['asset', 'automation', 'capture']), ...origin }),
  z.object({
    kind: z.literal('doctor'),
    ...origin,
    /** The pane the command is known to run in, when it names another terminal. */
    pane: z.object({ paneId: z.string().max(256), nativeSocket: z.string() }).optional(),
    session: z.string().optional(),
  }),
  z.object({ kind: z.literal('directory'), ...origin, path }),
  z.object({
    kind: z.literal('url'),
    ...origin,
    url: z.string().transform((value) => webUrl(value).href),
  }),
  z.object({
    kind: z.literal('file'),
    ...origin,
    filename: z.string().transform(safeFilename),
    size: z.number().int().nonnegative(),
    path: path.optional(),
  }),
])
type DoctorRequest = Extract<z.output<typeof requestSchema>, { kind: 'doctor' }>

/** A header as a request; undefined for anything that is not exactly one. */
function requestOf(header: unknown) {
  try {
    return requestSchema.parse(header)
  } catch {
    return undefined
  }
}

export interface CommandServices extends OriginServices {
  assets: AssetStore
  automation: Pick<AutomationService, 'serve' | 'upload' | 'authorizeAsset' | 'sessionStatus'>
  captures: CaptureService
  downloads: DownloadService
  references: ReferenceService
  browsers: Pick<BrowserSockets, 'recipient'>
}

const named = ({ id, name }: { id: string; name: string }) => ({ id, name })
/** Nobody uses the window in a browser now, and what a command shows goes to the one who does. */
const notAttached = (window: { name: string }): Refusal => ({
  reason: 'not-attached',
  terminal: window.name,
})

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
    const refuse = (refusal?: Refusal) => void socket.end(jsonLine({ ok: false, ...refusal }))
    let header: Record<string, unknown>
    try {
      header = JSON.parse(line.toString('utf8'))
    } catch {
      return refuse()
    }
    const request = requestOf(header)
    if (!request) return refuse()
    if (request.kind === 'doctor')
      return void socket.end(jsonLine({ ok: true, ...(await this.examine(connection, request)) }))
    const off = cliRefusal(cliSettingsOf(store, connection), request.kind)
    if (off) return refuse({ reason: off })
    const { runtime, window, refused } = await commandOrigin(this.services, connection, request)
    const unavailable = refused && { reason: refused, connection: connection.name }
    // A terminal named is the one meant: nothing goes on without it.
    if (unavailable && request.terminalId !== undefined) return refuse(unavailable)
    if (request.kind === 'asset') {
      // Assets need no window, but herdr knows every pane a command can come from.
      if (unavailable && runtime && !(runtime.runtime === 'hc' && refused === 'pane-not-found'))
        return refuse(unavailable)
      return serveAssetRequest(
        { store, files: assets, connection, runtimeId: runtime?.id, window, automation },
        header,
        socket,
      )
    }
    if (request.kind === 'automation' && header.action === 'upload') {
      // Without a target it goes to whoever controls the terminal it comes from.
      if (unavailable && header.target === undefined) return refuse(unavailable)
      return automation.upload(connection, window?.id, header, socket)
    }
    if (!runtime) return refuse(unavailable ?? { reason: 'runtime-not-found' })
    if (request.kind === 'automation') {
      if (header.action === 'start' && refused === 'runtime-offline') return refuse(unavailable)
      return automation.serve(runtime, window, header, socket)
    }
    if (!window) return refuse(unavailable ?? { reason: 'pane-not-found' })
    const recipient = await browsers.recipient(window.id)
    if (socket.destroyed) return
    if (!recipient?.isCurrent()) return refuse(notAttached(window))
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

  /** What a command from here could do now, and why not; it changes nothing. */
  private async examine(connection: Connection, request: DoctorRequest): Promise<DoctorReport> {
    const { store, automation, browsers, captures } = this.services
    const { pane, session } = request
    const allowed = cliSettingsOf(store, connection)
    // The terminal, the pane and the version are all read from one listing of a runtime.
    const listings = new Map<string, Promise<RuntimeSnapshot>>()
    const snapshot = (runtime: RuntimeConnection) =>
      listings.getOrInsertComputed(runtime.id, () => this.services.snapshot(runtime))
    const services = { ...this.services, snapshot }
    const sessionStatus = async () => {
      if (session === undefined) return
      const off = cliRefusal(allowed, 'automation')
      return off ? { refused: { reason: off } } : automation.sessionStatus(connection.id, session)
    }
    const [{ runtime, window, refused }, inPane, status] = await Promise.all([
      commandOrigin(services, connection, request),
      pane && commandOrigin(services, connection, pane),
      sessionStatus(),
    ])
    const capture = async (): Promise<Refusal | undefined> => {
      const off = cliRefusal(allowed, 'capture')
      if (off) return { reason: off }
      if (!window) return
      const recipient = await browsers.recipient(window.id)
      if (!recipient?.isCurrent()) return notAttached(window)
      return captureRefusal(captures, window.id, recipient.captureBase)
    }
    return {
      server: buildInfo.version,
      connection: named(connection),
      allowed,
      runtime: runtime && {
        id: runtime.id,
        kind: runtime.runtime,
        version: (await snapshot(runtime)).serverVersion,
      },
      terminal: window && named(window),
      refused: refused && { reason: refused, connection: connection.name },
      pane: inPane?.window && named(inPane.window),
      capture: await capture(),
      session: status,
    }
  }
}
