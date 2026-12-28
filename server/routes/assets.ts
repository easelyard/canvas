// Assets: their uploads, files, versions, association, deletion, archives and cards.
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import { Hono } from 'hono'
import { RequestError } from '../errors.ts'
import { requireFileBytes, requireSession } from './access.ts'
import { z } from 'zod'
import { assetPath, type NewFile } from '../asset-records.ts'
import { isBlobHash } from '../assets.ts'
import {
  assetNameValue,
  MAX_ASSET_DESCRIPTION,
  MAX_ASSET_FILES,
  provenanceKinds,
} from '../../shared/assets.ts'
import { idPattern } from '../../shared/ids.ts'
import { defaultPageSize, maxPageSize } from '../../shared/paging.ts'
import { isSystemCanvas } from '../../shared/system-canvases.ts'
import { nodeLayoutSchema, connectionKey, type Connection } from '../model.ts'
import type { Store } from '../state.ts'
import type { AppEnv } from './context.ts'

const hashSchema = z.string().refine(isBlobHash, 'Invalid content hash')
const fileSchema = z
  .object({ path: z.string().transform((value) => assetPath(value)), hash: hashSchema })
  .strict()
const filesSchema = z.array(fileSchema).min(1).max(MAX_ASSET_FILES)
const associationSchema = z
  .object({
    runtimeId: z.string().regex(idPattern('runtime')),
    terminalId: z.string().regex(idPattern('terminal')).optional(),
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
  if (value && !store.resolveRuntime(value.runtimeId))
    throw new RequestError(404, 'Runtime not found')
  if (value?.terminalId && store.directory.find(value.terminalId)?.runtimeId !== value.runtimeId)
    throw new RequestError(404, 'Terminal not found')
  return value ?? undefined
}
// Timelines, a page at a time: every Asset, or one terminal's, or those one kind of write made.
const pageSchema = associationSchema.partial().extend({
  order: z.enum(['created', 'updated']).default('created'),
  size: z.coerce.number().int().min(1).max(maxPageSize).default(defaultPageSize),
  page: z.coerce.number().int().min(1).optional(),
  focus: z.string().min(1).max(100).optional(),
  provenance: z.enum(provenanceKinds).optional(),
  unreadSince: z.coerce.number().int().nonnegative().optional(),
})

export const assetsApi = new Hono<AppEnv>()
  .get('/api/assets', (c) => {
    const query = pageSchema.parse(c.req.query())
    return c.json(c.var.app.store.assets.page(query))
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
      (isSystemCanvas(input.canvas.canvasId) || !store.canvases.get(input.canvas.canvasId))
    )
      return c.json({ error: 'Canvas not found' }, 404)
    const asset = records.create({
      provenance: { kind: 'upload' },
      ...(input.name !== undefined ? { name: input.name } : {}),
      description: input.description,
      association: associated(store, input.association),
      files: input.files,
      ...(input.canvas ? { card: input.canvas } : {}),
    })
    return c.json(asset, 201)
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
    const provenance = { kind: 'upload' } as const
    return c.json(records.addFiles(c.req.param('id'), input.files, { ...input, provenance }))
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
      .object({ paths: z.array(z.string()).min(1).max(MAX_ASSET_FILES).optional() })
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
  .post('/api/canvases/:id/assets', async (c) => {
    const { store } = c.var.app
    const id = c.req.param('id')
    const input = z
      .object({ assetId: z.string().regex(idPattern('asset')) })
      .merge(nodeLayoutSchema.pick({ x: true, y: true }))
      .strict()
      .parse(await c.req.json())
    if (isSystemCanvas(id) || !store.canvases.get(id))
      return c.json({ error: 'Canvas not found' }, 404)
    if (!store.assets.get(input.assetId)) return c.json({ error: 'Asset not found' }, 404)
    return c.json(
      store.canvases.view(
        store.canvases.addAssetCard(id, input.assetId, { x: input.x, y: input.y }),
      ),
    )
  })
  // A temporary preview of `canvas open` or of a scanned file, kept as an Asset of its terminal.
  .post('/api/downloads/:ticket/asset', async (c) => {
    const { store, downloads } = c.var.app
    const records = store.assets
    const { to, replace } = z
      .object({
        to: z.string().regex(idPattern('asset')).optional(),
        replace: z.boolean().optional(),
      })
      .strict()
      .parse(await c.req.json())
    const staged = downloads.staged(c.req.param('ticket'), c.var.session)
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
    const { kind, runtimeId, terminalId, window } = staged.from
    const provenance = {
      kind,
      connection: store.resolveRuntime(runtimeId)?.connection.name ?? staged.from.connection,
      ...(window ? { window } : {}),
    }
    if (to) return c.json(records.addFiles(to, [file], { replace, provenance }).asset)
    const association = { runtimeId, terminalId }
    return c.json(records.create({ provenance, association, files: [file] }), 201)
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
    const { store, assets } = c.var.app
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
      if (!store.access.hasSession(session)) abort()
    }
    c.req.raw.signal.addEventListener('abort', abort, { once: true })
    store.on('sessions', check)
    try {
      const body = c.req.raw.body
      const chunks: AsyncIterable<Uint8Array> = body
        ? Readable.fromWeb(body as ReadableStream)
        : Readable.from([])
      return c.json(await assets.receive(chunks, size, controller.signal), 201)
    } finally {
      c.req.raw.signal.removeEventListener('abort', abort)
      store.off('sessions', check)
    }
  },
)
