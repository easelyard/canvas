// Files on their way to a browser: those `canvas open` copies from a machine, and every staged file
// a browser session may read until it expires.
import { randomBytes } from 'node:crypto'
import type { Duplex } from 'node:stream'
import type { WindowContentOpen } from '../shared/window-content.ts'
import { abortable } from './abortable.ts'
import type { AssetStore } from './assets.ts'
import { endWith, jsonLine } from './lines.ts'
import { contentDisposition, type DownloadResponse } from './media.ts'
import { connectionKey, type Attachment, type Connection } from './model.ts'
import type { Recipient } from './terminal-channels.ts'

/** How long a staged file may be read, which is how long the store keeps it. */
const STAGED_MS = 60 * 60_000
/** How often a copy tells its command how far it is. */
const PROGRESS_MS = 100

/** A file a command sends, and the window it is sent from. */
export interface SentFile {
  filename: string
  size: number
  /** Where it is on the machine, when the command says. */
  path?: string
  runtimeId: string
  window: { id: string; name: string }
}

export class DownloadService {
  /** The copies under way, each with the connection it reads from. */
  private readonly copies = new Map<AbortController, string>()
  private readonly tickets = new Map<
    string,
    { session: string; assetId: string; timer: ReturnType<typeof setTimeout> }
  >()
  private readonly assets
  private readonly idleMs

  constructor(
    assets: Pick<AssetStore, 'begin' | 'readTemporary' | 'temporaryAttachment'>,
    /** How long a copy may go without bytes. */
    idleMs = 60_000,
  ) {
    this.assets = assets
    this.idleMs = idleMs
  }

  /**
   * Copies a command's file to Canvas, then offers it to the browser. The command is told of the
   * copy as it goes; it succeeds once the whole file is stored, whether or not a browser reads it.
   */
  async receive(
    connection: Connection,
    file: SentFile,
    command: Duplex,
    { channel, session }: Recipient,
  ): Promise<void> {
    const { size } = file
    const abort = new AbortController()
    const { signal } = abort
    this.copies.set(abort, connection.id)
    const lost = () => abort.abort('disconnected')
    command.once('close', lost)
    const idle = setTimeout(() => abort.abort('timed-out'), this.idleMs)
    idle.unref()
    let transferred = 0
    let reportedAt = 0
    const written = (bytes: number) => {
      transferred += bytes
      idle.refresh()
      if (Date.now() - reportedAt < PROGRESS_MS) return
      reportedAt = Date.now()
      command.write(jsonLine({ state: 'transferring', transferred, size }))
    }
    try {
      const stored = await abortable(this.copy(connection, file, command, signal, written), signal)
      command.end(jsonLine({ ok: true, state: 'completed', transferred, size }))
      channel.send({ type: 'download', ...this.offer(stored, session) })
    } catch {
      const reason = signal.aborted ? signal.reason : 'invalid-transfer'
      const state = reason === 'cancelled' ? 'cancelled' : 'failed'
      endWith(command, { ok: false, state, transferred, size, reason })
    } finally {
      clearTimeout(idle)
      command.off('close', lost)
      command.resume()
      this.copies.delete(abort)
    }
  }

  /** Stages exactly the declared bytes: a WebSocket stream has no half-close to say they ended. */
  private async copy(
    connection: Connection,
    { filename, size, path, runtimeId, window }: SentFile,
    command: Duplex,
    signal: AbortSignal,
    written: (bytes: number) => void,
  ): Promise<Attachment> {
    const upload = await this.assets.begin({ filename, size })
    try {
      signal.throwIfAborted()
      command.write(jsonLine({ ok: true, state: 'transferring', transferred: 0, size }))
      let left = size
      if (left)
        for await (const chunk of command.iterator({ destroyOnReturn: false })) {
          await upload.write(chunk)
          signal.throwIfAborted()
          written(chunk.length)
          left -= chunk.length
          if (!left) break
        }
      return await upload.complete(
        {
          staged: {
            kind: 'cli',
            runtimeId,
            terminalId: window.id,
            connection: connection.name,
            window: window.name,
          },
          ...(path && {
            origin: { connectionId: connection.id, connectionKey: connectionKey(connection), path },
          }),
        },
        signal,
      )
    } catch (error) {
      await upload.abort()
      throw error
    }
  }

  /** Lets the session read a staged file for a while; returns what its browser is told of it. */
  offer(file: Attachment, session: string): WindowContentOpen {
    const id = randomBytes(32).toString('base64url')
    const timer = setTimeout(() => this.tickets.delete(id), STAGED_MS)
    timer.unref()
    this.tickets.set(id, { session, assetId: file.id, timer })
    const { filename, size, mime, originPreview } = file
    return { id, url: `/api/downloads/${id}`, filename, size, mime, originPreview }
  }

  /** The staged file a ticket of this session names, with where it came from. */
  staged(id: string, session: string) {
    const ticket = this.tickets.get(id)
    return ticket?.session === session ? this.assets.temporaryAttachment(ticket.assetId) : undefined
  }

  async open(id: string, session: string): Promise<DownloadResponse | undefined> {
    const ticket = this.tickets.get(id)
    if (ticket?.session !== session) return
    const file = await this.assets.readTemporary(ticket.assetId)
    if (!file) {
      clearTimeout(ticket.timer)
      this.tickets.delete(id)
      return
    }
    const { filename, size, mime } = file.attachment
    const headers = {
      'Cache-Control': 'private, no-store',
      'Content-Disposition': contentDisposition(filename),
      'Content-Length': String(size),
      'Content-Type': 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
    }
    return {
      body: file.body,
      headers,
      previewHeaders: {
        ...headers,
        'Content-Type': mime,
        'Content-Disposition': contentDisposition(filename, 'inline'),
        'Content-Security-Policy':
          mime === 'application/pdf'
            ? "default-src 'none'; frame-ancestors 'self'"
            : "default-src 'none'; sandbox; frame-ancestors 'self'",
      },
      readRange: async (start, end) =>
        this.tickets.has(id)
          ? (await this.assets.readTemporary(ticket.assetId, { start, end }))?.body
          : undefined,
    }
  }

  /** A connection is gone: what its machine still sends ends. */
  closeConnection(connectionId: string) {
    for (const [abort, owner] of this.copies) if (owner === connectionId) abort.abort('cancelled')
  }

  close() {
    for (const abort of this.copies.keys()) abort.abort('cancelled')
    for (const { timer } of this.tickets.values()) clearTimeout(timer)
    this.tickets.clear()
  }
}
