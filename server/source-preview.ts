// Browser previews of a file on its own machine: a static server on that machine, reached by streams.
import type { CaptureLease } from './capture.ts'
import { CaptureService } from './capture.ts'
import { normalizeCapturePublicBase } from './capture-address.ts'
import { machines } from './machine.ts'
import { connectionKey, type FileOrigin, type Connection, type Store } from './state.ts'

export class SourcePreviewError extends Error {
  constructor(readonly code: 'source-preview-unavailable' | 'source-preview-start-failed') {
    super(
      code === 'source-preview-unavailable'
        ? 'Original connection is unavailable; open the file again from its connection'
        : 'Could not start the original preview',
    )
  }
}
interface Preview {
  origin: FileOrigin
  session: string
  /** The machine-side static server this preview owns. */
  server: string
  lease?: CaptureLease
  ready: Promise<{ id: string; url: string }>
  stop(): void
}

/** A browser preview owns a small static server on the machine that holds the file. */
export class SourcePreviewService {
  private previews = new Map<string, Preview>()
  private closed = false
  constructor(
    private readonly store: Store,
    private readonly captures: CaptureService,
    private readonly idleTtlMs = 30 * 60_000,
  ) {
    store.on('sessions', this.prune)
    store.on('change', this.prune)
  }
  private connection(origin: FileOrigin, session: string): Connection {
    const connection = this.store.get<Connection>('connection', origin.connectionId)
    if (
      this.closed ||
      !this.store.hasSession(session) ||
      !connection ||
      connectionKey(connection) !== origin.sourceKey
    )
      throw new SourcePreviewError('source-preview-unavailable')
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
    if (!origin || !/\.(?:html?|md|markdown|mdown|mkdn?|mdx)$/iu.test(origin.path))
      throw new SourcePreviewError('source-preview-unavailable')
    const connection = this.connection(origin, session),
      base = normalizeCapturePublicBase(publicBase)
    const key = JSON.stringify([session, origin.sourceKey, origin.path, base])
    const existing = this.previews.get(key)
    if (existing) {
      const result = await existing.ready
      await existing.lease!.ready(result.url)
      return result
    }
    if (this.previews.size >= 32) throw new SourcePreviewError('source-preview-start-failed')
    // The entry is reserved before the machine is asked, so a second browser request waits for
    // this preview instead of starting another server beside it.
    let stopped = false
    const controller = new AbortController()
    const start: { id?: string } = {}
    const preview: Preview = {
      origin,
      session,
      server: '',
      ready: undefined!,
      stop: () => {
        if (stopped) return
        stopped = true
        controller.abort()
        this.previews.delete(key)
        preview.lease?.close()
        if (start.id)
          void machines()
            .request(connection, { operation: 'preview-stop', id: start.id }, { timeoutMs: 5_000 })
            .catch(() => {})
      },
    }
    this.previews.set(key, preview)
    preview.ready = (async () => {
      let started: { id: string; port: number; path: string }
      try {
        const value = (await machines().request(
          connection,
          { operation: 'preview-start', file: origin.path },
          { timeoutMs: 15_000, signal: controller.signal },
        )) as { id?: unknown; port?: unknown; path?: unknown }
        if (
          typeof value?.id !== 'string' ||
          !Number.isInteger(value.port) ||
          (value.port as number) < 1 ||
          (value.port as number) > 65535 ||
          typeof value.path !== 'string' ||
          !/^\/(?:[A-Za-z0-9_.~-]|%[A-Fa-f0-9]{2})+$/u.test(value.path)
        )
          throw new SourcePreviewError('source-preview-start-failed')
        started = value as { id: string; port: number; path: string }
      } catch (error) {
        if (error instanceof SourcePreviewError) throw error
        throw new SourcePreviewError('source-preview-start-failed')
      }
      start.id = started.id
      preview.server = started.id
      // A preview stopped while its start was in flight leaves nothing behind.
      if (stopped) {
        void machines()
          .request(connection, { operation: 'preview-stop', id: started.id }, { timeoutMs: 5_000 })
          .catch(() => {})
        throw new SourcePreviewError('source-preview-start-failed')
      }
      this.connection(origin, session)
      preview.lease = this.captures.prepareCapture(connection, {
        publicBase: base,
        port: started.port,
        session,
        preview: 'static',
        idleTtlMs: this.idleTtlMs,
        onStop: preview.stop,
        onEnded: preview.stop,
      })
      const ready = await preview.lease.ready(`http://127.0.0.1:${started.port}${started.path}`)
      return { id: ready.id, url: ready.url }
    })()
    try {
      return await preview.ready
    } catch (error) {
      preview.stop()
      if (error instanceof SourcePreviewError) throw error
      throw new SourcePreviewError('source-preview-start-failed')
    }
  }
  async close(): Promise<void> {
    this.closed = true
    this.store.off('sessions', this.prune)
    this.store.off('change', this.prune)
    for (const preview of [...this.previews.values()]) preview.stop()
  }
}
