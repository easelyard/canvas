import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { CaptureLease } from './capture.ts'
import { CaptureService } from './capture.ts'
import { normalizeCapturePublicBase } from './capture-address.ts'
import { LineSplitter } from './lines.ts'
import { connectionOperation } from './source-cli.ts'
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
  child: ChildProcessWithoutNullStreams
  lease?: CaptureLease
  ready: Promise<{ id: string; url: string }>
  ended: Promise<void>
  stop(): void
}

/** Browser previews own a small connection-side static server, independent of any shell. */
export class SourcePreviewService {
  private previews = new Map<string, Preview>()
  private closing = new Set<Promise<void>>()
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
    const command = await connectionOperation(connection, 'serve-file-preview', [origin.path])
    this.connection(origin, session)
    const existing = this.previews.get(key)
    if (existing) {
      const result = await existing.ready
      await existing.lease!.ready(result.url)
      return result
    }
    if (this.previews.size >= 32) throw new SourcePreviewError('source-preview-start-failed')
    const child = spawn(command.file, command.args, {
      env: command.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    // Drain transport diagnostics without exposing host paths or SSH details to the browser.
    child.stderr.resume()
    child.stdin.on('error', () => {})
    let stopped = false
    const preview: Preview = {
      origin,
      session,
      child,
      ready: undefined!,
      ended: undefined!,
      stop: () => {
        if (stopped) return
        stopped = true
        this.previews.delete(key)
        preview.lease?.close()
        child.stdin.end()
        const kill = setTimeout(() => child.kill('SIGKILL'), 2000)
        kill.unref()
        this.closing.add(preview.ended)
        void preview.ended.finally(() => {
          clearTimeout(kill)
          this.closing.delete(preview.ended)
        })
      },
    }
    preview.ended = new Promise((resolve) =>
      child.once('close', () => {
        preview.stop()
        resolve()
      }),
    )
    this.previews.set(key, preview)
    preview.ready = (async () => {
      try {
        const { port, path } = await new Promise<{ port: number; path: string }>(
          (resolve, reject) => {
            const lines = new LineSplitter(16_384)
            const failed = () => {
              cleanup()
              reject(new SourcePreviewError('source-preview-start-failed'))
            }
            const timer = setTimeout(failed, 15_000)
            timer.unref()
            const data = (chunk: Buffer) => {
              try {
                const [line] = lines.push(chunk)
                if (!line) return
                const value = JSON.parse(line.toString('utf8'))
                if (
                  !Number.isInteger(value.port) ||
                  value.port < 1 ||
                  value.port > 65535 ||
                  typeof value.path !== 'string' ||
                  !/^\/(?:[A-Za-z0-9_.~-]|%[A-Fa-f0-9]{2})+$/u.test(value.path)
                )
                  return failed()
                cleanup()
                resolve(value)
              } catch {
                failed()
              }
            }
            const cleanup = () => {
              clearTimeout(timer)
              child.stdout.off('data', data)
              child.off('error', failed)
              child.off('close', failed)
            }
            child.stdout.on('data', data)
            child.once('error', failed)
            child.once('close', failed)
          },
        )
        child.stdout.resume()
        if (stopped) throw new SourcePreviewError('source-preview-unavailable')
        this.connection(origin, session)
        preview.lease = this.captures.prepareCapture(connection, {
          publicBase: base,
          port,
          session,
          preview: 'static',
          idleTtlMs: this.idleTtlMs,
          onStop: preview.stop,
          onEnded: preview.stop,
        })
        const ready = await preview.lease.ready(`http://127.0.0.1:${port}${path}`)
        return { id: ready.id, url: ready.url }
      } catch (error) {
        preview.stop()
        if (error instanceof SourcePreviewError) throw error
        throw new SourcePreviewError('source-preview-start-failed')
      }
    })()
    return preview.ready
  }
  async close(): Promise<void> {
    this.closed = true
    this.store.off('sessions', this.prune)
    this.store.off('change', this.prune)
    const previews = [...this.previews.values()]
    for (const preview of previews) preview.stop()
    await Promise.all(this.closing)
  }
}
