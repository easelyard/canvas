// `canvas assets` over a terminal's command socket: push, list, show, pull and rm, no browser.
import type { Duplex } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import type { AutomationService } from './automation/service.ts'
import { byteReader, endWith, jsonLine } from './lines.ts'
import { AssetConflict, assetPath, selected, type NewFile } from './asset-records.ts'
import type { AssetStore } from './assets.ts'
import { connectionKey, type Connection } from './model.ts'
import type { Store } from './state.ts'
import {
  assetNameValue,
  assetSize,
  MAX_ASSET_DESCRIPTION,
  MAX_ASSET_FILES,
  type AssetFileView,
  type AssetView,
} from '../shared/assets.ts'
import { isAbsolutePath } from '../shared/machine-path.ts'
import { assetInScope, cliRefusal, cliSettingsOf } from './cli-permissions.ts'

export interface CliAssetsContext {
  automation?: Pick<AutomationService, 'authorizeAsset'>
  store: Store
  files: AssetStore
  connection: Connection
  runtimeId?: string
  /** The window of the pane that asked; none when its pane is not one Canvas can name. */
  window?: { id: string; name: string }
  /** How long a transfer may go without moving. */
  idleMs?: number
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

const session = { session: z.string().optional() }
const name = z
  .string()
  .refine((value) => assetNameValue(value) !== undefined)
  .transform((value) => value.trim())
const description = z.string().max(MAX_ASSET_DESCRIPTION)
const paths = z.array(z.string())
const filePath = z.string().transform((value, context) => {
  try {
    return assetPath(value)
  } catch {
    context.addIssue({ code: 'custom', message: 'Invalid Asset path' })
    return z.NEVER
  }
})
const pushFile = z.object({
  path: filePath,
  size: z.number().int().nonnegative(),
  originPath: z.string().optional(),
})

const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), ...session, all: z.boolean().optional() }),
  z.object({
    action: z.literal('describe'),
    ...session,
    id: z.string(),
    name: name.optional(),
    description: description.optional(),
  }),
  z.object({ action: z.literal('show'), ...session, id: z.string() }),
  z.object({ action: z.literal('rm'), ...session, id: z.string(), paths: paths.optional() }),
  z.object({
    action: z.literal('pull'),
    ...session,
    id: z.string(),
    paths: paths.optional(),
    // `version` is the CLI protocol's; the file's is its own field.
    fileVersion: z.number().int().optional(),
  }),
  z.object({
    action: z.literal('push'),
    ...session,
    files: z.array(pushFile).min(1).max(MAX_ASSET_FILES),
    to: z.string().optional(),
    name: name.optional(),
    description: description.optional(),
    replace: z.boolean().optional(),
  }),
])
type Request = z.infer<typeof requestSchema>
type Authorize = (assetId?: string) => boolean

const IDLE_MS = 5 * 60_000

/** What a session asks for when it names one: an Assets read, or the change the action makes. */
const permission: Record<Request['action'], 'assets.read' | 'assets.push' | 'assets.remove'> = {
  list: 'assets.read',
  describe: 'assets.push',
  show: 'assets.read',
  rm: 'assets.remove',
  pull: 'assets.read',
  push: 'assets.push',
}

const targetOf = (request: Request) =>
  request.action === 'list' ? '' : request.action === 'push' ? (request.to ?? '') : request.id

interface Serving {
  context: CliAssetsContext
  socket: Duplex
  allowed?: Authorize
  idle: ReturnType<typeof setTimeout>
  /** Which Assets the connection's CLI may reach; with none, the CLI was refused already. */
  scope: ReturnType<typeof cliSettingsOf>['assets']
  reply(value: object): void
  end(value: object): void
  fail(reason: string, extra?: object): undefined
  /** The Asset a request names, if it exists and the connection may reach it; else refused. */
  reach(id: string): AssetView | undefined
}

function serving(
  context: CliAssetsContext,
  socket: Duplex,
  allowed: Authorize | undefined,
  idle: ReturnType<typeof setTimeout>,
): Serving {
  const { store, connection } = context
  const records = store.assets
  const scope = cliSettingsOf(store, connection).assets
  const reply = (value: object) => {
    if (!socket.destroyed) socket.write(jsonLine(value))
  }
  const end = (value: object) => {
    if (!socket.destroyed) socket.end(jsonLine(value))
  }
  const fail = (reason: string, extra: object = {}) => {
    endWith(socket, { ok: false, reason, ...extra })
    return undefined
  }
  const reach = (id: string) => {
    const found = records.get(id)
    if (!found) return fail('asset-not-found')
    if (!assetInScope(scope, connection, found, store)) return fail('cli-assets-scope')
    return found
  }
  return { context, socket, allowed, idle, scope, reply, end, fail, reach }
}

function reachable(serving: Serving, item: AssetView) {
  const { store, connection } = serving.context
  if (!assetInScope(serving.scope, connection, item, store)) return false
  return !serving.allowed || serving.allowed(item.id)
}

function list(serving: Serving, request: { all?: boolean }) {
  const { context } = serving
  const terminalId = context.window?.id
  const own = (item: AssetView) =>
    item.runtimeId === context.runtimeId &&
    (terminalId ? item.terminalId === terminalId : !item.terminalId)
  const assets = context.store.assets
    .views()
    .filter((item) => reachable(serving, item) && (request.all || own(item)))
  serving.end({ ok: true, assets: assets.map(summary) })
}

function describe(serving: Serving, request: Extract<Request, { action: 'describe' }>) {
  const { name, description } = request
  if (name === undefined && description === undefined) return serving.fail('asset-invalid')
  if (!serving.reach(request.id)) return
  serving.context.store.assets.update(request.id, {
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
  })
  serving.end({ ok: true })
}

function show(serving: Serving, request: Extract<Request, { action: 'show' }>) {
  const found = serving.reach(request.id)
  if (found) serving.end({ ok: true, asset: found })
}

function remove(serving: Serving, request: Extract<Request, { action: 'rm' }>) {
  if (!serving.reach(request.id)) return
  const result = serving.context.store.assets.removeFiles(request.id, request.paths)
  serving.end({ ok: true, deleted: result.deleted, removed: result.removed })
}

interface Chosen {
  path: string
  size: number
  hash: string
  version: number
}

/** The files a pull takes: all of them, or those a selector names, at one version if asked. */
function chooseFiles(
  files: AssetFileView[],
  selectors: string[],
  version: number | undefined,
): Chosen[] | string {
  const all = files.map((file) => file.path)
  const matches = selectors.map((selector) => selected(all, selector))
  if (matches.some((match) => !match.length)) return 'asset-path-not-found'
  const wanted = new Set(selectors.length ? matches.flat() : all)
  const chosen: Chosen[] = []
  for (const { path, current, versions } of files) {
    if (!wanted.has(path)) continue
    const picked =
      version === undefined ? current : versions.find((item) => item.version === version)
    if (!picked) return 'asset-version-not-found'
    chosen.push({ path, size: picked.size, hash: picked.hash, version: picked.version })
  }
  return chosen
}

/** Access that ends during a pull ends the pull, as a machine that hangs up does. */
function allowedChunks(serving: Serving) {
  return async function* (input: AsyncIterable<Buffer>) {
    for await (const chunk of input) {
      if (serving.allowed && !serving.allowed()) throw new Error('No longer authorized')
      serving.idle.refresh()
      yield chunk
    }
  }
}

async function pull(serving: Serving, request: Extract<Request, { action: 'pull' }>) {
  const found = serving.reach(request.id)
  if (!found) return
  const chosen = chooseFiles(found.files, request.paths ?? [], request.fileVersion)
  if (typeof chosen === 'string') return serving.fail(chosen)
  serving.reply({
    ok: true,
    name: found.name,
    files: chosen.map(({ path, size, version }) => ({ path, size, version })),
  })
  for (const file of chosen) {
    const body = await serving.context.files.readBlob(file.hash, file.size)
    if (!body) return void serving.socket.destroy()
    await pipeline(body, allowedChunks(serving), serving.socket, { end: false })
  }
  serving.socket.end()
}

function newFile(
  file: { path: string; originPath?: string },
  hash: string,
  connection: Connection,
): NewFile {
  const { originPath } = file
  if (!isAbsolutePath(originPath)) return { path: file.path, hash }
  return {
    path: file.path,
    hash,
    originPath,
    origin: {
      connectionId: connection.id,
      connectionKey: connectionKey(connection),
      path: originPath,
    },
  }
}

async function receiveFiles(
  serving: Serving,
  request: Extract<Request, { action: 'push' }>,
): Promise<NewFile[]> {
  const { connection, files: assets } = serving.context
  const take = byteReader(serving.socket)
  serving.reply({ ok: true, state: 'ready' })
  const files: NewFile[] = []
  for (const file of request.files) {
    const { hash } = await assets.receive(take(file.size), file.size)
    files.push(newFile(file, hash, connection))
  }
  return files
}

function writePush(
  serving: Serving,
  request: Extract<Request, { action: 'push' }>,
  current: Connection,
  files: NewFile[],
) {
  const { context, socket } = serving
  const records = context.store.assets
  const { window } = context
  // Everything the CLI sends is a CLI upload, of this connection and the window its pane belongs
  // to; an update records that on the versions it writes.
  const provenance = {
    kind: 'cli' as const,
    connection: current.name,
    ...(window ? { window: window.name } : {}),
  }
  const named = {
    ...(request.name !== undefined ? { name: request.name } : {}),
    ...(request.description !== undefined ? { description: request.description } : {}),
  }
  const result =
    request.to !== undefined
      ? records.addFiles(request.to, files, {
          replace: request.replace === true,
          pushedBy: current.id,
          provenance,
          ...named,
        })
      : {
          asset: records.create({
            provenance,
            ...named,
            description: request.description ?? '',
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
  socket.end(
    jsonLine({
      ok: true,
      id: result.asset.id,
      changed: result.changed,
      unchanged: result.unchanged,
    }),
  )
}

async function push(serving: Serving, request: Extract<Request, { action: 'push' }>) {
  const { context } = serving
  const { store, connection } = context
  if (request.to !== undefined && !serving.reach(request.to)) return
  const files = await receiveFiles(serving, request)
  if (serving.allowed && !serving.allowed()) return serving.fail('automation-denied')
  const current = store.get<Connection>('connection', connection.id)
  if (!current || connectionKey(current) !== connectionKey(connection))
    return serving.fail('connection-changed')
  // A transfer takes time: what the connection's CLI may do is asked again as it writes.
  const settings = cliSettingsOf(store, current)
  const refused = cliRefusal(settings, 'asset')
  if (refused) return serving.fail(refused)
  if (request.to !== undefined) {
    const target = store.assets.get(request.to)
    if (!target) return serving.fail('asset-not-found')
    if (!assetInScope(settings.assets, current, target, store))
      return serving.fail('cli-assets-scope')
  }
  try {
    writePush(serving, request, current, files)
  } catch (error) {
    if (error instanceof AssetConflict)
      return serving.fail('asset-conflict', { paths: error.paths })
    throw error
  }
}

function serve(serving: Serving, request: Request): unknown {
  switch (request.action) {
    case 'list':
      return list(serving, request)
    case 'describe':
      return describe(serving, request)
    case 'show':
      return show(serving, request)
    case 'rm':
      return remove(serving, request)
    case 'pull':
      return pull(serving, request)
    case 'push':
      return push(serving, request)
  }
}

async function serveWith(
  context: CliAssetsContext,
  request: Request,
  socket: Duplex,
  allowed?: Authorize,
  signal?: AbortSignal,
): Promise<void> {
  // Transfers can be long, but one that stops moving gives up its slot.
  const idle = setTimeout(() => socket.destroy(), context.idleMs ?? IDLE_MS)
  idle.unref()
  const refresh = () => idle.refresh()
  const stop = () => clearTimeout(idle)
  const abort = () => socket.destroy()
  socket.on('data', refresh)
  socket.once('close', stop)
  if (signal) {
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  }
  const common = serving(context, socket, allowed, idle)
  try {
    await serve(common, request)
  } catch {
    common.fail('asset-failed')
  } finally {
    clearTimeout(idle)
    socket.off('data', refresh)
    socket.off('close', stop)
    signal?.removeEventListener('abort', abort)
  }
}

/** Serves one request; every reply is one JSON line, then file bytes for a pull. */
export async function serveAssetRequest(
  context: CliAssetsContext,
  header: Record<string, unknown>,
  socket: Duplex,
): Promise<void> {
  const parsed = requestSchema.safeParse(header)
  if (!parsed.success) return endWith(socket, { ok: false, reason: 'asset-invalid' })
  const request = parsed.data
  if (request.session === undefined) return serveWith(context, request, socket)
  if (!context.automation) return endWith(socket, { ok: false, reason: 'automation-denied' })
  const target = targetOf(request)
  if (target.length > 100) return endWith(socket, { ok: false, reason: 'asset-invalid' })
  const authorized = await context.automation.authorizeAsset(
    context.connection,
    request.session,
    permission[request.action],
    target,
    socket,
    (allowed, signal) => serveWith(context, request, socket, allowed, signal),
  )
  if (!authorized) endWith(socket, { ok: false, reason: 'automation-denied' })
}
