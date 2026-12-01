import type { WindowContentOpen } from '../shared/window-content.ts'
import type { AssetStore } from './assets.ts'
import { readSourceFile, regularSourceFiles, type SourceFile } from './source-file.ts'
import { assetPath, type NewFile } from './asset-records.ts'
import { sourceConnectionKey, type Source, type Store } from './state.ts'

interface Access {
  sessionId: string
  sourceId: string
  sourceKey: string
}

export interface WindowFileOptions {
  store: Store
  assets: AssetStore
  /** The name a window has now, while it is open; a scan's provenance records it. */
  windowName(sourceId: string, windowId: string): string | undefined
  registerStaged(assetId: string, sessionId: string): string
  readFile?(source: Source, path: string, signal: AbortSignal): Promise<SourceFile>
  regularFiles?(source: Source, paths: string[], signal: AbortSignal): Promise<Map<string, string>>
}

/**
 * Files a browser found on a window's screen, read on that window's source for the signed-in
 * session. A session that can type into the terminal can name any of its files; every request
 * ends when the session signs out or the connection changes.
 */
export class WindowFileService {
  private readonly active = new Map<AbortController, Access & { transfer: boolean }>()
  constructor(private readonly options: WindowFileOptions) {
    options.store.on('sessions', this.invalidate)
    options.store.on('change', this.invalidate)
  }

  private valid(access: Access) {
    const source = this.options.store.get<Source>('source', access.sourceId)
    return (
      !!source &&
      sourceConnectionKey(source) === access.sourceKey &&
      this.options.store.hasSession(access.sessionId)
    )
  }

  private invalidate = () => {
    for (const [controller, access] of this.active) if (!this.valid(access)) controller.abort()
  }

  private async run<T>(
    source: Source,
    sessionId: string,
    transfer: boolean,
    signal: AbortSignal,
    task: (signal: AbortSignal, current: () => void) => Promise<T>,
  ): Promise<T> {
    if (!this.options.store.hasSession(sessionId)) throw new Error('Please sign in')
    const access = { sessionId, sourceId: source.id, sourceKey: sourceConnectionKey(source) }
    if (
      transfer &&
      [...this.active.values()].filter((item) => item.transfer && item.sourceId === source.id)
        .length >= 4
    )
      throw new Error('Too many file transfers; try again when one finishes')
    const controller = new AbortController(),
      abort = () => controller.abort()
    signal.throwIfAborted()
    signal.addEventListener('abort', abort, { once: true })
    this.active.set(controller, { ...access, transfer })
    try {
      return await task(controller.signal, () => {
        controller.signal.throwIfAborted()
        if (!this.valid(access)) throw new Error('Connection changed; scan again')
      })
    } finally {
      signal.removeEventListener('abort', abort)
      this.active.delete(controller)
    }
  }

  /** Which of these paths name regular files, each mapped to the path it was found at. */
  check(source: Source, paths: string[], sessionId: string, signal: AbortSignal) {
    return this.run(source, sessionId, false, signal, async (signal, current) => {
      const files = await (this.options.regularFiles || regularSourceFiles)(source, paths, signal)
      current()
      return files
    })
  }

  /** Copies one source file to Canvas as a staged download of this window. */
  open(
    source: Source,
    windowId: string,
    path: string,
    sessionId: string,
    signal: AbortSignal,
  ): Promise<WindowContentOpen> {
    return this.run(source, sessionId, true, signal, async (signal, current) => {
      let file: SourceFile | undefined, upload: Awaited<ReturnType<AssetStore['begin']>> | undefined
      try {
        file = await (this.options.readFile || readSourceFile)(source, path, signal)
        current()
        upload = await this.options.assets.begin({ filename: file.filename, size: file.size })
        for await (const bytes of file.chunks) {
          current()
          await upload.write(bytes)
        }
        current()
        const asset = await upload.complete(
          {
            staged: {
              kind: 'scan',
              sourceId: source.id,
              windowId,
              connection: source.name,
              window: this.options.windowName(source.id, windowId),
            },
            origin: { sourceId: source.id, sourceKey: sourceConnectionKey(source), path },
          },
          signal,
        )
        const id = this.options.registerStaged(asset.id, sessionId)
        return {
          id,
          filename: asset.filename,
          size: asset.size,
          mime: asset.mime,
          sourcePreview: asset.sourcePreview,
          url: `/api/downloads/${id}`,
        }
      } catch (error) {
        await upload?.abort()
        throw error
      } finally {
        await file?.close()
      }
    })
  }

  /**
   * Copies chosen source files into one Asset of this window: a new one, or `to`. Every file is
   * stored before the Asset changes, so a failed copy changes nothing.
   */
  save(
    source: Source,
    windowId: string,
    paths: string[],
    sessionId: string,
    options: { to?: string; replace?: boolean },
    signal: AbortSignal,
  ) {
    return this.run(source, sessionId, true, signal, async (signal, current) => {
      const files: NewFile[] = []
      for (const path of paths) {
        const file = await (this.options.readFile || readSourceFile)(source, path, signal)
        try {
          current()
          const { hash } = await this.options.assets.receive(file.chunks, file.size, signal)
          files.push({
            path: assetPath(file.filename),
            hash,
            sourcePath: path,
            origin: { sourceId: source.id, sourceKey: sourceConnectionKey(source), path },
          })
        } finally {
          await file.close()
        }
      }
      current()
      // A scan's save records the window it was read in, as that window is called now.
      const records = this.options.store.assets,
        window = this.options.windowName(source.id, windowId),
        provenance = {
          kind: 'scan' as const,
          connection: source.name,
          ...(window ? { window } : {}),
        }
      if (options.to)
        return records.addFiles(options.to, files, { replace: options.replace, provenance }).asset
      return records.create({
        provenance,
        association: { sourceId: source.id, windowId },
        files,
      })
    })
  }

  closeSource(sourceId: string) {
    for (const [controller, access] of this.active)
      if (access.sourceId === sourceId) controller.abort()
  }

  close() {
    this.options.store.off('sessions', this.invalidate)
    this.options.store.off('change', this.invalidate)
    for (const controller of this.active.keys()) controller.abort()
  }
}
