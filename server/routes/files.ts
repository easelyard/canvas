// Files, media links, uploads and downloads.
import { Readable } from 'node:stream'
import { Hono } from 'hono'
import { requireFileBytes, requireSession } from './access.ts'
import { z } from 'zod'
import { MediaTickets } from '../media.ts'
import { mediaPath } from '../../shared/blob-url.ts'
import { idSource } from '../../shared/ids.ts'
import { receiveFile } from '../canvas-files.ts'
import { captureAddress } from '../capture-address.ts'
import { OriginPreviewError } from '../origin-preview.ts'
import { isBlobHash } from '../assets.ts'
import { storedBackgroundContentType } from '../backgrounds.ts'
import { zipSize, zipStream } from '../zip.ts'
import { storedFilesSchema } from './schemas.ts'
import { getMimeType } from 'hono/utils/mime'
import type { AppEnv, RouteContext } from './context.ts'

function mediaReaders(store: RouteContext['store'], options: RouteContext['options']) {
  async function blob(hash: string, filename: string, download: boolean) {
    if (!isBlobHash(hash) || !options.assets) return
    const size = store.blobSize(hash)
    const body = size === undefined ? undefined : await options.assets.readBlob(hash, size)
    if (!body || size === undefined) return
    const mime = getMimeType(filename) || 'application/octet-stream'
    const disposition = download ? 'attachment' : 'inline'
    const fallback = filename.replace(/[^\x20-\x7e]|["\\]/gu, '_')
    const encoded = encodeURIComponent(filename).replace(
      /[!'()*]/gu,
      (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    )
    return {
      body,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(size),
        'Content-Disposition': `${disposition}; filename="${fallback}"; filename*=UTF-8''${encoded}`,
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Security-Policy':
          mime === 'application/pdf'
            ? "default-src 'none'; frame-ancestors 'self'"
            : "default-src 'none'; sandbox; frame-ancestors 'self'",
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'private, max-age=31536000, immutable',
      },
      readRange: (start: number, end: number) =>
        options.assets!.readBlob(hash, size, { start, end }),
    }
  }

  async function read(path: string, session: string, download: boolean) {
    const blobMatch = /^\/api\/blobs\/([0-9a-f]{64})\/([^/?#\x00-\x20]+)$/u.exec(path)
    if (blobMatch) {
      let filename: string
      try {
        filename = decodeURIComponent(blobMatch[2]!)
      } catch {
        return
      }
      return blob(blobMatch[1]!, filename, download)
    }
    const downloadMatch = /^\/api\/downloads\/([A-Za-z0-9_-]{1,150})$/u.exec(path)
    if (downloadMatch) {
      const file = await options.openDownload?.(downloadMatch[1]!, session)
      return (
        file && {
          ...file,
          headers: download ? file.headers : (file.previewHeaders ?? file.headers),
        }
      )
    }
    const backgroundMatch = /^\/api\/backgrounds\/([A-Za-z0-9_-]{1,150})$/u.exec(path)
    if (backgroundMatch) {
      const image = store.getBackground(backgroundMatch[1]!)
      const body = image && (await options.assets?.readBlob(image.hash, image.size))
      if (!image || !body) return
      const bytes = Buffer.concat(await body.toArray())
      return {
        body: Readable.from(bytes),
        headers: {
          'Content-Type': storedBackgroundContentType(bytes),
          'Content-Length': String(bytes.byteLength),
          'Cross-Origin-Resource-Policy': 'same-origin',
        },
      }
    }
    const archiveMatch = new RegExp(`^/api/assets/(${idSource('asset')})/archive$`, 'u').exec(path)
    if (!archiveMatch || !options.assets) return
    const asset = store.assets.get(archiveMatch[1]!)
    if (!asset) return
    const files = options.assets
    const entries = asset.files.map((file) => ({
      path: file.path,
      size: file.current.size,
      modified: file.current.createdAt,
      open: () => files.readBlob(file.current.hash, file.current.size),
    }))
    const name = `${asset.name}.zip`
    const fallback = name.replace(/[^\x20-\x7e]|["\\]/gu, '_')
    const encoded = encodeURIComponent(name).replace(
      /[!'()*]/gu,
      (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    )
    return {
      body: Readable.from(zipStream(entries)),
      headers: {
        'Content-Type': 'application/zip',
        'Content-Length': String(zipSize(entries)),
        'Content-Disposition': `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    }
  }

  return { blob, read }
}

interface MediaState {
  readers: ReturnType<typeof mediaReaders>
  /** Tickets issued by the protected API and opened by the public one. */
  tickets: MediaTickets
}

// One reader set and one ticket map per app; the route modules themselves stay constants.
const mediaStates = new WeakMap<RouteContext, MediaState>()

function mediaState(app: RouteContext): MediaState {
  const existing = mediaStates.get(app)
  if (existing) return existing
  const readers = mediaReaders(app.store, app.options)
  const state: MediaState = {
    readers,
    tickets: new MediaTickets(
      (session) => app.store.hasSession(session),
      (path, session, download) => readers.read(path, session, download),
      app.origins,
    ),
  }
  mediaStates.set(app, state)
  return state
}

export const mediaApi = new Hono<AppEnv>().post('/api/media-tickets', async (c) => {
  const input = z
    .object({ path: z.string().regex(mediaPath), download: z.boolean().optional() })
    .strict()
    .parse(await c.req.json())
  const ticket = await mediaState(c.var.app).tickets.create(
    input.path,
    c.var.session,
    input.download,
  )
  return ticket ? c.json(ticket) : c.json({ error: 'Media not found' }, 404)
})

export const mediaPublicApi = new Hono<AppEnv>().on(
  ['GET', 'HEAD'],
  '/api/media/:ticket',
  async (c) => {
    const response = await mediaState(c.var.app).tickets.open(
      c.req.param('ticket'),
      c.req.method,
      c.req.header('range'),
    )
    return response || c.json({ error: 'Media link expired' }, 404)
  },
)

export const filesApi = new Hono<AppEnv>()
  .post('/api/canvases/:id/notes/:note/file-references', async (c) => {
    const { store } = c.var.app
    const input = z
      .object({ files: storedFilesSchema })
      .strict()
      .parse(await c.req.json())
    const assets = store.referenceNoteFiles(c.req.param('id'), c.req.param('note'), input.files)
    return assets ? c.json(assets) : c.json({ error: 'Note or file not found' }, 404)
  })
  .get('/api/downloads/:ticket', async (c) => {
    const { options } = c.var.app
    const download = await options.openDownload?.(c.req.param('ticket'), c.var.session)
    if (!download) return c.json({ error: 'Download expired' }, 404)
    const headers =
      c.req.query('preview') === '1' && c.req.query('download') !== '1'
        ? (download.previewHeaders ?? download.headers)
        : download.headers
    return c.newResponse(Readable.toWeb(download.body) as ReadableStream, 200, headers)
  })
  .post('/api/downloads/:id/preview', async (c) => {
    const { options } = c.var.app
    if (!options.previewFile)
      return c.json(
        { error: 'Original HTML preview unavailable', code: 'origin-preview-unavailable' },
        404,
      )
    let publicBase: string
    try {
      const body = z
        .object({ apiBase: z.string().max(2048) })
        .strict()
        .parse(await c.req.json())
      const url = new URL(c.req.url)
      url.searchParams.set('apiBase', body.apiBase)
      publicBase = captureAddress(url, c.req.header('x-forwarded-prefix'))!
    } catch {
      return c.json({ error: 'Invalid Canvas API base', code: 'origin-preview-invalid-base' }, 400)
    }
    try {
      return c.json(await options.previewFile(c.req.param('id'), c.var.session, publicBase))
    } catch (error) {
      if (error instanceof OriginPreviewError)
        return c.json(
          { error: error.message, code: error.code },
          error.code === 'origin-preview-unavailable' ? 404 : 502,
        )
      return c.json(
        { error: 'Could not start the original HTML preview', code: 'origin-preview-start-failed' },
        502,
      )
    }
  })
  .on(['GET', 'HEAD'], '/api/blobs/:hash/:filename', async (c) => {
    let filename: string
    try {
      filename = decodeURIComponent(c.req.param('filename'))
    } catch {
      return c.json({ error: 'File not found' }, 404)
    }
    const file = await mediaState(c.var.app).readers.blob(
      c.req.param('hash'),
      filename,
      c.req.query('download') === '1',
    )
    if (!file) return c.json({ error: 'File not found' }, 404)
    const { body, headers } = file
    if (c.req.method === 'HEAD') {
      body.destroy()
      return c.newResponse(null, 200, headers)
    }
    return c.newResponse(Readable.toWeb(body) as ReadableStream, 200, headers)
  })

export const filesUploadApi = new Hono<AppEnv>()
  .put('/api/uploads/:token', requireSession, requireFileBytes, async (c) => {
    const { options } = c.var.app
    const status =
      (await options.uploads?.receive(c.req.param('token'), c.var.session, c.req.raw)) ?? 404
    return status === 204
      ? c.body(null, 204)
      : c.json({ error: status === 404 ? 'Upload expired' : 'Upload failed' }, status)
  })
  .post('/api/canvases/:id/notes/:note/files', requireSession, requireFileBytes, async (c) => {
    const { store, options } = c.var.app
    const id = c.req.param('id'),
      noteId = c.req.param('note')
    if (!store.hasNote(id, noteId) || !options.assets)
      return c.json({ error: 'Note not found' }, 404)
    const input = z
      .object({
        filename: z.string().min(1).max(255),
        size: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      })
      .strict()
      .parse(c.req.query())
    return c.json(
      await receiveFile(
        store,
        options.assets,
        input,
        { canvasId: id, noteId },
        () => store.hasNote(id, noteId),
        c.req.raw,
        c.var.session,
      ),
      201,
    )
  })
