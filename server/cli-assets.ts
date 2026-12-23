// `canvas assets` over a terminal's command socket: push, list, show, pull and rm, no browser.
import type { Duplex } from 'node:stream'
import type { AutomationService } from './automation/service.ts'
import { jsonLine } from './lines.ts'
import { AssetConflict, assetPath, type NewFile } from './asset-records.ts'
import type { AssetStore } from './assets.ts'
import { connectionKey, type Connection } from './model.ts'
import type { Store } from './state.ts'
import {
  assetNameValue,
  assetSize,
  MAX_ASSET_DESCRIPTION,
  MAX_ASSET_FILES,
  type AssetView,
} from '../shared/assets.ts'
import { assetInScope, cliRefusal, cliSettingsOf } from './cli-permissions.ts'

/** Reads exact byte counts from a socket, in order. */
class ByteReader {
  private chunks: Buffer[] = []
  private waiting?: () => void
  private ended = false
  private readonly socket

  constructor(socket: Duplex) {
    this.socket = socket
    socket.on('data', (chunk: Buffer) => {
      this.chunks.push(chunk)
      socket.pause()
      this.waiting?.()
    })
    socket.once('end', () => {
      this.ended = true
      this.waiting?.()
    })
    socket.once('close', () => {
      this.ended = true
      this.waiting?.()
    })
  }
  async *take(size: number): AsyncGenerator<Uint8Array> {
    let remaining = size
    while (remaining > 0) {
      if (!this.chunks.length) {
        if (this.ended) throw new Error('Push ended before its files')
        await new Promise<void>((resolve) => {
          this.waiting = () => {
            this.waiting = undefined
            resolve()
          }
          this.socket.resume()
        })
        continue
      }
      const chunk = this.chunks[0]!
      if (chunk.length <= remaining) {
        this.chunks.shift()
        remaining -= chunk.length
        yield chunk
      } else {
        this.chunks[0] = chunk.subarray(remaining)
        yield chunk.subarray(0, remaining)
        remaining = 0
      }
    }
  }
}

export interface CliAssetsContext {
  automation?: Pick<AutomationService, 'authorizeAsset'>
  store: Store
  files: AssetStore
  connection: Connection
  runtimeId?: string
  /** The window of the pane that asked; none when its pane is not one Canvas can name. */
  window?: { id: string; name: string }
}

function summary(asset: AssetView) {
  return {
    id: asset.id,
    name: asset.name,
    description: asset.description,
    files: asset.files.length,
    size: assetSize(asset),
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
    ...(asset.terminalId ? { terminalId: asset.terminalId } : {}),
  }
}

const validDescription = (value: unknown): value is string | undefined =>
  value === undefined || (typeof value === 'string' && value.length <= MAX_ASSET_DESCRIPTION)
const validSize = (value: unknown) =>
  Number.isSafeInteger(value) &&
  (value as number) >= 0 &&
  (value as number) <= Number.MAX_SAFE_INTEGER

const IDLE_MS = 5 * 60_000

/** Resolves once the socket can take more, or once it is gone and never will. */
const writable = (socket: Duplex) =>
  new Promise<void>((resolve) => {
    const done = () => {
      socket.off('drain', done)
      socket.off('close', done)
      resolve()
    }
    socket.on('drain', done)
    socket.on('close', done)
  })

/** Serves one request; every reply is one JSON line, then file bytes for a pull. */
export async function serveAssetRequest(
  context: CliAssetsContext,
  header: Record<string, unknown>,
  socket: Duplex,
): Promise<void> {
  const { store, connection } = context,
    records = store.assets
  // Which Assets the connection's CLI may reach; with none, the CLI was refused already.
  const scope = cliSettingsOf(store, connection).assets
  const reply = (value: object) => {
    if (!socket.destroyed) socket.write(jsonLine(value))
  }
  const fail = (reason: string, extra: object = {}) =>
    void socket.end(jsonLine({ ok: false, reason, ...extra }))
  /** The Asset a request names, if it exists and the connection may reach it; else refused. */
  const reach = (id: unknown) => {
    const found = typeof id === 'string' ? records.get(id) : undefined
    if (!found) fail('asset-not-found')
    else if (!assetInScope(scope, connection, found, store)) fail('cli-assets-scope')
    else return found
  }
  let authorized: ((assetId?: string) => boolean) | undefined
  if (header.session !== undefined) {
    if (typeof header.session !== 'string' || !context.automation) return fail('automation-denied')
    const op =
      header.action === 'rm'
        ? 'assets.remove'
        : header.action === 'push' || header.action === 'describe'
          ? 'assets.push'
          : 'assets.read'
    const target =
      header.action === 'list' ? '' : header.action === 'push' ? (header.to ?? '') : header.id
    if (typeof target !== 'string' || target.length > 100) return fail('asset-invalid')
    authorized = await context.automation.authorizeAsset(
      connection,
      header.session,
      op,
      target,
      socket,
    )
    if (!authorized) return fail('automation-denied')
  }
  // Transfers can be long, but one that stops moving gives up its slot.
  const idle = setTimeout(() => socket.destroy(), IDLE_MS)
  idle.unref()
  socket.on('data', () => idle.refresh())
  socket.once('close', () => clearTimeout(idle))
  try {
    switch (header.action) {
      case 'list': {
        const all = header.all === true
        const terminalId = context.window?.id
        const assets = records
          .views()
          .filter(
            (item) =>
              assetInScope(scope, connection, item, store) &&
              (!authorized || authorized(item.id)) &&
              (all ||
                (item.runtimeId === context.runtimeId &&
                  (terminalId ? item.terminalId === terminalId : !item.terminalId))),
          )
        return void socket.end(jsonLine({ ok: true, assets: assets.map(summary) }))
      }
      case 'describe': {
        if (!reach(header.id)) return
        // Either alone changes that, and a name with no files is how an Asset is renamed.
        const name = header.name
        const description = header.description
        if (
          (name === undefined && description === undefined) ||
          (name !== undefined && (typeof name !== 'string' || !assetNameValue(name))) ||
          !validDescription(description)
        )
          return fail('asset-invalid')
        records.update(header.id as string, {
          ...(typeof name === 'string' ? { name: name.trim() } : {}),
          ...(typeof description === 'string' ? { description } : {}),
        })
        return void socket.end(jsonLine({ ok: true }))
      }
      case 'show': {
        const found = reach(header.id)
        if (!found) return
        return void socket.end(jsonLine({ ok: true, asset: found }))
      }
      case 'rm': {
        if (!reach(header.id)) return
        const paths = header.paths
        if (
          paths !== undefined &&
          (!Array.isArray(paths) || !paths.every((path) => typeof path === 'string'))
        )
          return fail('asset-invalid')
        const result = records.removeFiles(header.id as string, paths as string[] | undefined)
        return void socket.end(
          jsonLine({ ok: true, deleted: result.deleted, removed: result.removed }),
        )
      }
      case 'pull': {
        const found = reach(header.id)
        if (!found) return
        // `version` is the CLI protocol's; the file's is its own field.
        const version = header.fileVersion
        const wanted = header.paths
        if (
          wanted !== undefined &&
          (!Array.isArray(wanted) || !wanted.every((path) => typeof path === 'string'))
        )
          return fail('asset-invalid')
        if (
          version !== undefined &&
          (!Number.isInteger(version) || (wanted as string[] | undefined)?.length !== 1)
        )
          return fail('asset-invalid')
        const selectors = (wanted as string[] | undefined) ?? []
        const chosen = selectors.length
          ? found.files.filter((file) =>
              selectors.some(
                (selector) =>
                  file.path === selector ||
                  file.path.startsWith(selector.replace(/\/*$/u, '') + '/'),
              ),
            )
          : found.files
        if (
          !chosen.length ||
          selectors.some(
            (selector) =>
              !chosen.some(
                (file) =>
                  file.path === selector ||
                  file.path.startsWith(selector.replace(/\/*$/u, '') + '/'),
              ),
          )
        )
          return fail('asset-path-not-found')
        const files = chosen.map((file) => {
          const picked =
            version === undefined
              ? file.current
              : file.versions.find((item) => item.version === version)
          return (
            picked && {
              path: file.path,
              size: picked.size,
              hash: picked.hash,
              version: picked.version,
            }
          )
        })
        if (files.some((file) => !file)) return fail('asset-version-not-found')
        reply({
          ok: true,
          name: found.name,
          files: files.map((file) => ({
            path: file!.path,
            size: file!.size,
            version: file!.version,
          })),
        })
        for (const file of files) {
          const body = await context.files.readBlob(file!.hash, file!.size)
          if (!body) return void socket.destroy()
          for await (const chunk of body as AsyncIterable<Buffer>) {
            if (authorized && !authorized()) {
              body.destroy()
              socket.destroy()
              return
            }
            if (!socket.write(chunk)) await writable(socket)
            if (socket.destroyed) return void body.destroy()
          }
        }
        return void socket.end()
      }
      case 'push': {
        const list = header.files
        if (
          !Array.isArray(list) ||
          !list.length ||
          list.length > MAX_ASSET_FILES ||
          !list.every((file) => file && typeof file.path === 'string' && validSize(file.size)) ||
          !validDescription(header.description) ||
          (header.name !== undefined &&
            (typeof header.name !== 'string' || !assetNameValue(header.name))) ||
          (header.to !== undefined && typeof header.to !== 'string')
        )
          return fail('asset-invalid')
        const paths = (list as Array<{ path: string; size: number }>).map((file) => {
          try {
            return assetPath(file.path)
          } catch {
            return undefined
          }
        })
        if (paths.some((path) => !path)) return fail('asset-invalid')
        if (header.to !== undefined && !reach(header.to)) return
        const reader = new ByteReader(socket)
        reply({ ok: true, state: 'ready' })
        const files: NewFile[] = []
        for (const [index, file] of (
          list as Array<{ path: string; size: number; originPath?: unknown }>
        ).entries()) {
          const { hash } = await context.files.receive(reader.take(file.size), file.size)
          const originPath =
            typeof file.originPath === 'string' && file.originPath.startsWith('/')
              ? file.originPath.slice(0, 8192)
              : undefined
          files.push({
            path: paths[index]!,
            hash,
            ...(originPath
              ? {
                  originPath,
                  origin: {
                    connectionId: connection.id,
                    connectionKey: connectionKey(connection),
                    path: originPath,
                  },
                }
              : {}),
          })
        }
        if (authorized && !authorized()) return fail('automation-denied')
        const current = store.get<Connection>('connection', connection.id)
        if (!current || connectionKey(current) !== connectionKey(connection))
          return fail('connection-changed')
        // A transfer takes time: what the connection's CLI may do is asked again as it writes.
        const settings = cliSettingsOf(store, current)
        const refused = cliRefusal(settings, 'asset')
        if (refused) return fail(refused)
        if (header.to !== undefined) {
          const target = records.get(header.to as string)
          if (!target) return fail('asset-not-found')
          if (!assetInScope(settings.assets, current, target, store))
            return fail('cli-assets-scope')
        }
        try {
          // Everything the CLI sends is a CLI upload, of this connection and the window its pane
          // belongs to; an update records that on the versions it writes.
          const { window } = context
          const provenance = {
            kind: 'cli' as const,
            connection: current.name,
            ...(window ? { window: window.name } : {}),
          }
          const result =
            header.to !== undefined
              ? records.addFiles(header.to as string, files, {
                  replace: header.replace === true,
                  pushedBy: current.id,
                  provenance,
                  ...(header.name !== undefined ? { name: header.name as string } : {}),
                  ...(header.description !== undefined
                    ? { description: header.description as string }
                    : {}),
                })
              : {
                  asset: records.create({
                    provenance,
                    ...(header.name !== undefined ? { name: header.name as string } : {}),
                    description: (header.description as string | undefined) ?? '',
                    ...(context.runtimeId
                      ? {
                          association: {
                            runtimeId: context.runtimeId,
                            ...(window ? { terminalId: window.id } : {}),
                          },
                        }
                      : {}),
                    pushedBy: current.id,
                    files,
                  }),
                  changed: files.map((file) => file.path),
                  unchanged: [] as string[],
                }
          return void socket.end(
            jsonLine({
              ok: true,
              id: result.asset.id,
              changed: result.changed,
              unchanged: result.unchanged,
            }),
          )
        } catch (error) {
          if (error instanceof AssetConflict) return fail('asset-conflict', { paths: error.paths })
          throw error
        }
      }
      default:
        return fail('asset-invalid')
    }
  } catch {
    if (!socket.destroyed) fail('asset-failed')
  }
}
