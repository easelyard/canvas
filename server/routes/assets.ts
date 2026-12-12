// Assets: their uploads, files, versions, association, deletion, archives and cards.
import { Readable } from 'node:stream'
import { Hono } from 'hono'
import { requireFileBytes, requireSession } from './access.ts'
import { z } from 'zod'
import { AssetConflict, assetPath, type NewFile } from '../asset-records.ts'
import { isBlobHash } from '../assets.ts'
import { zipSize, zipStream } from '../zip.ts'
import { assetNameValue, MAX_ASSET_DESCRIPTION, provenanceKinds } from '../../shared/assets.ts'
import { idPattern } from '../../shared/ids.ts'
import { defaultPageSize, maxPageSize } from '../../shared/paging.ts'
import { isSystemCanvas } from '../../shared/system-canvases.ts'
import {
  nodeLayoutSchema,
  connectionKey,
  type Canvas,
  type Connection,
  type Store,
} from '../state.ts'
import type { AppEnv } from './context.ts'
import { captureAddress } from '../capture-address.ts'
import { OriginPreviewError } from '../origin-preview.ts'

const hashSchema = z.string().refine(isBlobHash, 'Invalid content hash')
const fileSchema = z
  .object({ path: z.string().transform((value) => assetPath(value)), hash: hashSchema })
  .strict()
const filesSchema = z.array(fileSchema).min(1).max(4096)
const associationSchema = z
  .object({
    runtimeId: z.string().regex(idPattern('runtime')),
    windowId: z.string().min(1).max(300).optional(),
  })
  .strict()
const descriptionSchema = z.string().max(MAX_ASSET_DESCRIPTION)
/** An Asset's title: 1–80 characters, trimmed, never a path, a control or a hidden name. */
const nameSchema = z
  .string()
  .trim()
  .min(1)
  .refine((value) => assetNameValue(value) !== undefined, 'Invalid Asset name')

const associated = (store: Store, value: z.infer<typeof associationSchema> | null | undefined) => {
  if (value && !store.resolveRuntime(value.runtimeId)) throw new Error('Runtime not found')
  return value ?? undefined
}
const conflict = (error: unknown) =>
  error instanceof AssetConflict
    ? { error: error.message, code: 'asset-conflict', paths: error.paths }
    : undefined

// Timelines, a page at a time: every Asset, or one terminal's, or those one kind of write made.
const pageSchema = associationSchema
  .partial()
  .extend({
    order: z.enum(['created', 'updated']).default('created'),
    size: z.coerce.number().int().min(1).max(maxPageSize).default(defaultPageSize),
    page: z.coerce.number().int().min(1).optional(),
    focus: z.string().min(1).max(100).optional(),
    provenance: z.enum(provenanceKinds).optional(),
    /** Only unread Assets: `1`, absent for every Asset. */
    unread: z.literal('1').optional(),
  })
  .refine((query) => !query.windowId || query.runtimeId, 'A terminal needs its Runtime')

export const assetsApi = new Hono<AppEnv>()
  .get('/api/assets', (c) => {
    const query = pageSchema.parse(c.req.query())
    return c.json(c.var.app.store.assets.page({ ...query, unread: query.unread !== undefined }))
  })
  .post('/api/assets', async (c) => {
    const { store } = c.var.app
    const records = store.assets
    const input = z
      .object({
        files: filesSchema,
        name: nameSchema.optional(),
        description: descriptionSchema.optional(),
        association: associationSchema.optional(),
        canvas: z
          .object({
            canvasId: z.string().regex(idPattern('canvas')),
            x: z.number().finite(),
            y: z.number().finite(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .parse(await c.req.json())
    if (
      input.canvas &&
      (isSystemCanvas(input.canvas.canvasId) || !store.get('canvas', input.canvas.canvasId))
    )
      return c.json({ error: 'Canvas not found' }, 404)
    try {
      const asset = records.create({
        provenance: { kind: 'upload' },
        ...(input.name !== undefined ? { name: input.name } : {}),
        description: input.description,
        association: associated(store, input.association),
        files: input.files,
        ...(input.canvas ? { card: input.canvas } : {}),
      })
      return c.json(asset, 201)
    } catch (error) {
      const body = conflict(error)
      if (body) return c.json(body, 409)
      throw error
    }
  })
  .post('/api/assets/:id/files', async (c) => {
    const records = c.var.app.store.assets
    const input = z
      .object({
        files: filesSchema,
        replace: z.boolean().optional(),
        name: nameSchema.optional(),
        description: descriptionSchema.optional(),
      })
      .strict()
      .parse(await c.req.json())
    try {
      return c.json(
        records.addFiles(c.req.param('id'), input.files, {
          ...input,
          provenance: { kind: 'upload' },
        }),
      )
    } catch (error) {
      const body = conflict(error)
      if (body) return c.json(body, 409)
      throw error
    }
  })
  .patch('/api/assets/:id', async (c) => {
    const { store } = c.var.app
    const records = store.assets
    const input = z
      .object({
        name: nameSchema.optional(),
        description: descriptionSchema.optional(),
        association: associationSchema.nullable().optional(),
      })
      .strict()
      .parse(await c.req.json())
    return c.json(
      records.update(c.req.param('id'), {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.association !== undefined
          ? { association: associated(store, input.association) ?? null }
          : {}),
      }),
    )
  })
  .post('/api/assets/:id/restore', async (c) => {
    const records = c.var.app.store.assets
    const { path, version } = z
      .object({ path: z.string(), version: z.number().int().positive() })
      .strict()
      .parse(await c.req.json())
    return c.json(records.restoreVersion(c.req.param('id'), assetPath(path), version))
  })
  .post('/api/assets/:id/remove', async (c) => {
    const records = c.var.app.store.assets
    const { paths } = z
      .object({ paths: z.array(z.string()).min(1).max(4096).optional() })
      .strict()
      .parse(await c.req.json())
    return c.json(records.removeFiles(c.req.param('id'), paths))
  })
  .post('/api/asset-undo/:token', (c) => {
    const asset = c.var.app.store.assets.undoDelete(c.req.param('token'))
    return asset ? c.json(asset) : c.json({ error: 'Undo expired' }, 404)
  })
  // A person opened this Asset: any of its files, its download, its site, a card that shows it.
  .post('/api/assets/:id/read', (c) => {
    c.var.app.store.assets.markRead(c.req.param('id'))
    return c.body(null, 204)
  })
  .get('/api/assets/:id/archive', (c) => {
    const { store, options } = c.var.app
    const asset = store.assets.get(c.req.param('id'))
    if (!asset || !options.assets) return c.json({ error: 'Asset not found' }, 404)
    const files = options.assets
    const entries = asset.files.map((file) => ({
      path: file.path,
      size: file.current.size,
      modified: file.current.createdAt,
      open: () => files.readBlob(file.current.hash, file.current.size),
    }))
    const stream = zipStream(entries)
    const name = `${asset.name}.zip`
    const fallback = name.replace(/[^\x20-\x7e]|["\\]/gu, '_')
    return c.newResponse(Readable.toWeb(stream) as ReadableStream, 200, {
      'Content-Type': 'application/zip',
      // A media ticket serves only content of a known length.
      'Content-Length': String(zipSize(entries)),
      'Content-Disposition': `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    })
  })
  .post('/api/canvases/:id/assets', async (c) => {
    const { store } = c.var.app
    const id = c.req.param('id')
    const input = z
      .object({ assetId: z.string().regex(idPattern('asset')) })
      .merge(nodeLayoutSchema.pick({ x: true, y: true }))
      .strict()
      .parse(await c.req.json())
    if (isSystemCanvas(id) || !store.get<Canvas>('canvas', id))
      return c.json({ error: 'Canvas not found' }, 404)
    if (!store.assets.get(input.assetId)) return c.json({ error: 'Asset not found' }, 404)
    return c.json(
      store.canvasView(store.addAssetCard(id, input.assetId, { x: input.x, y: input.y })),
    )
  })
  // A temporary preview of `canvas open` or of a scanned file, kept as an Asset of its terminal.
  .post('/api/downloads/:ticket/asset', async (c) => {
    const { store, options } = c.var.app
    const records = store.assets
    const { to, replace } = z
      .object({
        to: z.string().regex(idPattern('asset')).optional(),
        replace: z.boolean().optional(),
      })
      .strict()
      .parse(await c.req.json())
    const id = options.stagedAssetId?.(c.req.param('ticket'), c.var.session)
    const staged = id ? options.assets?.temporaryAttachment(id) : undefined
    if (!staged) return c.json({ error: 'Preview expired; open the file again' }, 404)
    // Its origin counts only while its connection still has the address it was read at; the
    // provenance records where it was read whatever became of that.
    const connection =
      staged.origin && store.get<Connection>('connection', staged.origin.connectionId)
    const file: NewFile = {
      path: assetPath(staged.attachment.filename),
      hash: staged.attachment.hash,
      ...(staged.origin ? { originPath: staged.origin.path } : {}),
      ...(connection && connectionKey(connection) === staged.origin!.connectionKey
        ? { origin: staged.origin }
        : {}),
    }
    // Kept now, it records the connection as it is called now, or as it was when the file was read.
    const { kind, runtimeId, windowId, window } = staged.from
    const provenance = {
      kind,
      connection: store.resolveRuntime(runtimeId)?.connection.name ?? staged.from.connection,
      ...(window ? { window } : {}),
    }
    try {
      if (to) return c.json(records.addFiles(to, [file], { replace, provenance }).asset)
      return c.json(
        records.create({ provenance, association: { runtimeId, windowId }, files: [file] }),
        201,
      )
    } catch (error) {
      const body = conflict(error)
      if (body) return c.json(body, 409)
      throw error
    }
  })
  // HTML and Markdown files that came from a connection preview from their original directory.
  .post('/api/assets/:id/preview', async (c) => {
    const { store, options } = c.var.app
    const body = z
      .object({
        path: z.string(),
        version: z.number().int().positive().optional(),
        apiBase: z.string().max(2048),
      })
      .strict()
      .parse(await c.req.json())
    const file = store.assets.file(c.req.param('id'), assetPath(body.path), body.version)
    if (!file || !options.previewOrigin)
      return c.json(
        { error: 'Original preview unavailable', code: 'origin-preview-unavailable' },
        404,
      )
    let publicBase: string
    try {
      const url = new URL(c.req.url)
      url.searchParams.set('apiBase', body.apiBase)
      publicBase = captureAddress(url, c.req.header('x-forwarded-prefix'))!
    } catch {
      return c.json({ error: 'Invalid Canvas API base', code: 'origin-preview-invalid-base' }, 400)
    }
    try {
      return c.json(await options.previewOrigin(file.origin, c.var.session, publicBase))
    } catch (error) {
      if (error instanceof OriginPreviewError)
        return c.json(
          { error: error.message, code: error.code },
          error.code === 'origin-preview-unavailable' ? 404 : 502,
        )
      throw error
    }
  })
  .get('/api/settings/asset-prune', (c) => {
    const limit = z.coerce.number().int().min(0).max(1000).parse(c.req.query('limit'))
    return c.json(c.var.app.store.assets.prunePreview(limit))
  })

// Raw bytes first: an Asset names its files' content by hash once every upload is complete.
export const assetsUploadApi = new Hono<AppEnv>().post(
  '/api/blobs',
  requireSession,
  requireFileBytes,
  async (c) => {
    const { store, options } = c.var.app
    if (!options.assets) return c.json({ error: 'File storage unavailable' }, 503)
    const size = z.coerce
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .parse(c.req.query('size'))
    const session = c.var.session
    const controller = new AbortController(),
      abort = () => controller.abort()
    const check = () => {
      if (!store.hasSession(session)) abort()
    }
    c.req.raw.signal.addEventListener('abort', abort, { once: true })
    store.on('sessions', check)
    try {
      const body = c.req.raw.body
      const chunks: AsyncIterable<Uint8Array> = body
        ? Readable.fromWeb(body as import('node:stream/web').ReadableStream)
        : Readable.from([])
      return c.json(await options.assets.receive(chunks, size, controller.signal), 201)
    } finally {
      c.req.raw.signal.removeEventListener('abort', abort)
      store.off('sessions', check)
    }
  },
)
