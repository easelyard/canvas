// Browser previews of a file on its own machine: a static server on that machine, reached by streams.
import { z } from 'zod'
import type { CaptureLease, CaptureService } from './capture.ts'
import { normalizeCapturePublicBase } from './capture-address.ts'
import { machines } from './machine.ts'
import { connectionKey, type FileOrigin, type Connection } from './model.ts'
import type { Store } from './state.ts'
import { PREVIEW_IDLE_MS } from '../shared/connect.ts'

export class OriginPreviewError extends Error {
  readonly code

  constructor(code: 'origin-preview-unavailable' | 'origin-preview-start-failed') {
    super(
      code === 'origin-preview-unavailable'
        ? 'Original connection is unavailable; open the file again from its connection'
        : 'Could not start the original preview',
    )
    this.code = code
  }
}
/** The server a machine started for a file. */
const previewServer = z.object({
  id: z.string(),
  port: z.number().int().min(1).max(65535),
  path: z.string().regex(/^\/(?:[A-Za-z0-9_.~-]|%[A-Fa-f0-9]{2})+$/u),
})

interface Preview {
  origin: FileOrigin
  session: string
  lease?: CaptureLease
  ready: Promise<{ id: string; url: string }>
  stop(): void
}

/** A browser preview owns a small static server on the machine that holds the file. */
export class OriginPreviewService {
  private previews = new Map<string, Preview>()
  private closed = false
  private readonly store
  private readonly captures
  private readonly idleTtlMs

  constructor(store: Store, captures: CaptureService, idleTtlMs = PREVIEW_IDLE_MS) {
    this.store = store
    this.captures = captures
    this.idleTtlMs = idleTtlMs
    store.on('sessions', this.prune)
    store.on('change', this.prune)
  }
  private connection(origin: FileOrigin, session: string): Connection {
    const connection = this.store.get<Connection>('connection', origin.connectionId)
    if (
      this.closed ||
      !this.store.access.hasSession(session) ||
      !connection ||
      connectionKey(connection) !== origin.connectionKey
    )
      throw new OriginPreviewError('origin-preview-unavailable')
    return connection
  }
  private prune = () => {
    for (const preview of this.previews.values()) {
      try {
        this.connection(preview.origin, preview.session)
      } catch {
        preview.stop()
      }
    }
  }
  async open(
    origin: FileOrigin | undefined,
    session: string,
    publicBase: string,
  ): Promise<{ id: string; url: string }> {
    try {
      return await this.preview(origin, session, normalizeCapturePublicBase(publicBase))
    } catch (error) {
      if (error instanceof OriginPreviewError) throw error
      throw new OriginPreviewError('origin-preview-start-failed')
    }
  }
  private async preview(origin: FileOrigin | undefined, session: string, publicBase: string) {
    if (!origin || !/\.(?:html?|md|markdown|mdown|mkdn?|mdx)$/iu.test(origin.path))
      throw new OriginPreviewError('origin-preview-unavailable')
    const connection = this.connection(origin, session)
    const key = JSON.stringify([session, origin.connectionKey, origin.path, publicBase])
    const existing = this.previews.get(key)
    if (existing) {
      const result = await existing.ready
      await existing.lease!.ready(result.url)
      return result
    }
    if (this.previews.size >= 32) throw new OriginPreviewError('origin-preview-start-failed')
    // The entry is reserved before the machine is asked, so a second browser request waits for
    // this preview instead of starting another server beside it.
    const controller = new AbortController()
    let started: { id: string; port: number; path: string } | undefined
    const stopServer = () => {
      if (started)
        void machines()
          .request(connection, { operation: 'preview-stop', id: started.id }, { timeoutMs: 5_000 })
          .catch(() => {})
    }
    const preview: Preview = {
      origin,
      session,
      ready: undefined!,
      stop: () => {
        if (controller.signal.aborted) return
        controller.abort()
        this.previews.delete(key)
        preview.lease?.close()
        stopServer()
      },
    }
    this.previews.set(key, preview)
    preview.ready = (async () => {
      started = previewServer.parse(
        await machines().request(
          connection,
          { operation: 'preview-start', file: origin.path },
          { timeoutMs: 15_000, signal: controller.signal },
        ),
      )
      // A preview stopped while its start was in flight leaves nothing behind.
      if (controller.signal.aborted) {
        stopServer()
        throw new OriginPreviewError('origin-preview-start-failed')
      }
      this.connection(origin, session)
      preview.lease = this.captures.prepareCapture(connection, {
        publicBase,
        port: started.port,
        session,
        preview: 'static',
        idleTtlMs: this.idleTtlMs,
        onStop: preview.stop,
        onEnded: preview.stop,
      })
      const { id, url } = await preview.lease.ready(
        `http://127.0.0.1:${started.port}${started.path}`,
      )
      return { id, url }
    })()
    try {
      return await preview.ready
    } catch (error) {
      preview.stop()
      throw error
    }
  }
  close() {
    this.closed = true
    this.store.off('sessions', this.prune)
    this.store.off('change', this.prune)
    for (const preview of this.previews.values()) preview.stop()
  }
}
