import type { WindowContentOpen } from '../shared/window-content.ts'
import type { AssetStore } from './assets.ts'
import {
  readConnectionFile,
  regularConnectionFiles,
  type ConnectionFile,
} from './connection-files.ts'
import { posix } from 'node:path'
import { assetPath, type NewFile } from './asset-records.ts'
import { connectionKey, type Connection } from './model.ts'
import type { DownloadService } from './downloads.ts'
import type { Store } from './state.ts'
import type { TerminalManager } from './terminals.ts'

interface Access {
  sessionId: string
  runtimeId: string
  runtimeKey: string
}

export interface WindowFileOptions {
  store: Store
  assets: AssetStore
  /** An open window's name is what a scan's provenance records. */
  terminals: Pick<TerminalManager, 'windowName'>
  downloads: Pick<DownloadService, 'offer'>
  readFile?(connection: Connection, path: string, signal: AbortSignal): Promise<ConnectionFile>
  regularFiles?(
    connection: Connection,
    paths: string[],
    signal: AbortSignal,
  ): Promise<Map<string, string>>
}

/**
 * Each file and where it goes in an Asset: under its name, or, where several have one name, under
 * its path below the directory they share.
 */
function assetPlaces(paths: string[]): [path: string, place: string][] {
  const files = [...new Set(paths)]
  const named = Map.groupBy(files, (path) => posix.basename(path))
  /** An Asset has no root and no drive: `C:/a` lies in `C`. */
  const split = (path: string) =>
    path
      .replace(/^([A-Za-z]):/u, '$1')
      .split('/')
      .filter(Boolean)
  return files.map((path) => {
    const parts = split(path)
    const same = named.get(posix.basename(path))!.map(split)
    const shared =
      same.length > 1
        ? parts.findIndex((part, index) => same.some((other) => other[index] !== part))
        : -1
    return [path, assetPath(parts.slice(shared).join('/'))]
  })
}

/**
 * Files a browser found on a window's screen, read on that window's connection for the signed-in
 * session. A session that can type into the terminal can name any of its files; every request
 * ends when the session signs out or the connection changes.
 */
export class WindowFileService {
  private readonly active = new Map<AbortController, Access & { transfer: boolean }>()
  private readonly options

  constructor(options: WindowFileOptions) {
    this.options = options
    options.store.on('sessions', this.invalidate)
    options.store.on('change', this.invalidate)
  }

  private valid(access: Access) {
    const resolved = this.options.store.resolveRuntime(access.runtimeId)
    return (
      !!resolved &&
      connectionKey(resolved.runtime) === access.runtimeKey &&
      this.options.store.access.hasSession(access.sessionId)
    )
  }

  private invalidate = () => {
    for (const [controller, access] of this.active) if (!this.valid(access)) controller.abort()
  }

  private async run<T>(
    runtimeId: string,
    sessionId: string,
    transfer: boolean,
    signal: AbortSignal,
    task: (signal: AbortSignal, current: () => void) => Promise<T>,
  ): Promise<T> {
    if (!this.options.store.access.hasSession(sessionId)) throw new Error('Please sign in')
    const runtime = this.options.store.requireRuntime(runtimeId).runtime
    const access = { sessionId, runtimeId, runtimeKey: connectionKey(runtime) }
    if (
      transfer &&
      [...this.active.values()].filter((item) => item.transfer && item.runtimeId === runtimeId)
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
  check(terminalId: string, paths: string[], sessionId: string, signal: AbortSignal) {
    const { runtimeId } = this.options.store.directory.require(terminalId)
    return this.run(runtimeId, sessionId, false, signal, async (signal, current) => {
      const connection = this.options.store.requireRuntime(runtimeId).connection
      const files = await (this.options.regularFiles || regularConnectionFiles)(
        connection,
        paths,
        signal,
      )
      current()
      return files
    })
  }

  /** Copies one connection file to Canvas as a staged download of this window. */
  open(
    terminalId: string,
    path: string,
    sessionId: string,
    signal: AbortSignal,
  ): Promise<WindowContentOpen> {
    const { runtimeId } = this.options.store.directory.require(terminalId)
    return this.run(runtimeId, sessionId, true, signal, async (signal, current) => {
      const { connection } = this.options.store.requireRuntime(runtimeId)
      let file: ConnectionFile | undefined,
        upload: Awaited<ReturnType<AssetStore['begin']>> | undefined
      try {
        file = await (this.options.readFile || readConnectionFile)(connection, path, signal)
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
              runtimeId,
              terminalId,
              connection: connection.name,
              window: this.options.terminals.windowName(terminalId),
            },
            origin: { connectionId: connection.id, connectionKey: connectionKey(connection), path },
          },
          signal,
        )
        return this.options.downloads.offer(asset, sessionId)
      } catch (error) {
        await upload?.abort()
        throw error
      } finally {
        await file?.close()
      }
    })
  }

  /**
   * Copies chosen connection files into one Asset of this window: a new one, or `to`. Every file is
   * stored before the Asset changes, so a failed copy changes nothing.
   */
  save(
    terminalId: string,
    paths: string[],
    sessionId: string,
    options: { to?: string; replace?: boolean },
    signal: AbortSignal,
  ) {
    const { runtimeId } = this.options.store.directory.require(terminalId)
    return this.run(runtimeId, sessionId, true, signal, async (signal, current) => {
      const { connection } = this.options.store.requireRuntime(runtimeId)
      const files: NewFile[] = []
      for (const [path, place] of assetPlaces(paths)) {
        const file = await (this.options.readFile || readConnectionFile)(connection, path, signal)
        try {
          current()
          const { hash } = await this.options.assets.receive(file.chunks, file.size, signal)
          files.push({
            path: place,
            hash,
            originPath: path,
            origin: { connectionId: connection.id, connectionKey: connectionKey(connection), path },
          })
        } finally {
          await file.close()
        }
      }
      current()
      // A scan's save records the window it was read in, as that window is called now.
      const records = this.options.store.assets,
        window = this.options.terminals.windowName(terminalId),
        provenance = {
          kind: 'scan' as const,
          connection: connection.name,
          ...(window ? { window } : {}),
        }
      if (options.to)
        return records.addFiles(options.to, files, { replace: options.replace, provenance }).asset
      return records.create({
        provenance,
        association: { runtimeId, terminalId },
        files,
      })
    })
  }

  closeConnection(connectionId: string) {
    for (const [controller, access] of this.active)
      if (this.options.store.resolveRuntime(access.runtimeId)?.connection.id === connectionId)
        controller.abort()
  }

  close() {
    this.options.store.off('sessions', this.invalidate)
    this.options.store.off('change', this.invalidate)
    for (const controller of this.active.keys()) controller.abort()
  }
}
