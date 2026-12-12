// Files, media links, uploads and downloads.
import { Readable } from 'node:stream'
import { Hono } from 'hono'
import { requireFileBytes, requireSession } from './access.ts'
import { z } from 'zod'
import { MediaTickets } from '../media.ts'
import { mediaPath } from '../../shared/blob-url.ts'
import { receiveFile } from '../canvas-files.ts'
import { captureAddress } from '../capture-address.ts'
import { SourcePreviewError } from '../source-preview.ts'
import { isBlobHash } from '../assets.ts'
import { storedBackgroundContentType } from '../backgrounds.ts'
import { zipSize, zipStream } from '../zip.ts'
import { storedFilesSchema } from './schemas.ts'
import { getMimeType } from 'hono/utils/mime'
import type { RouteContext } from './context.ts'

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
    const archiveMatch = /^\/api\/assets\/(cva_[0-9a-hjkmnp-tv-z]{12})\/archive$/u.exec(path)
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

export function mediaRoutes({ store, options, origins }: RouteContext) {
  const publicRoutes = new Hono()
  const protectedRoutes = new Hono()
  const { read } = mediaReaders(store, options)
  const media = new MediaTickets(
    (token) => store.hasSession(token),
    async (path, session, download) => {
      return await read(path, session, download)
    },
    origins,
  )
  protectedRoutes.post('/api/media-tickets', async (c) => {
    const input = z
      .object({ path: z.string().regex(mediaPath), download: z.boolean().optional() })
      .strict()
      .parse(await c.req.json())
    const ticket = await media.create(input.path, c.get('session'), input.download)
    return ticket ? c.json(ticket) : c.json({ error: 'Media not found' }, 404)
  })
  publicRoutes.on(['GET', 'HEAD'], '/api/media/:ticket', async (c) => {
    const response = await media.open(c.req.param('ticket'), c.req.method, c.req.header('range'))
    return response || c.json({ error: 'Media link expired' }, 404)
  })
  return { publicRoutes, protectedRoutes }
}

export function fileRoutes({ store, options }: RouteContext) {
  const app = new Hono()
  const uploads = new Hono()
  const { blob, read } = mediaReaders(store, options)
  uploads.put('/api/uploads/:token', requireSession(store), requireFileBytes, async (c) => {
    const status =
      (await options.uploads?.receive(c.req.param('token'), c.get('session'), c.req.raw)) ?? 404
    return status === 204
      ? c.body(null, 204)
      : c.json({ error: status === 404 ? 'Upload expired' : 'Upload failed' }, status)
  })
  uploads.post(
    '/api/canvases/:id/notes/:note/files',
    requireSession(store),
    requireFileBytes,
    async (c) => {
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
          c.get('session'),
        ),
        201,
      )
    },
  )
  app.post('/api/canvases/:id/notes/:note/file-references', async (c) => {
    const input = z
      .object({ files: storedFilesSchema })
      .strict()
      .parse(await c.req.json())
    const assets = store.referenceNoteFiles(c.req.param('id'), c.req.param('note'), input.files)
    return assets ? c.json(assets) : c.json({ error: 'Note or file not found' }, 404)
  })
  app.get('/api/downloads/:ticket', async (c) => {
    if (c.req.method !== 'GET') return c.body(null, 405)
    const download = await options.openDownload?.(c.req.param('ticket'), c.get('session'))
    if (!download) return c.json({ error: 'Download expired' }, 404)
    const headers =
      c.req.query('preview') === '1' && c.req.query('download') !== '1'
        ? (download.previewHeaders ?? download.headers)
        : download.headers
    return c.newResponse(Readable.toWeb(download.body) as ReadableStream, 200, headers)
  })
  app.post('/api/downloads/:id/preview', async (c) => {
    if (!options.previewFile)
      return c.json(
        { error: 'Original HTML preview unavailable', code: 'source-preview-unavailable' },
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
      return c.json({ error: 'Invalid Canvas API base', code: 'source-preview-invalid-base' }, 400)
    }
    try {
      return c.json(await options.previewFile(c.req.param('id'), c.get('session'), publicBase))
    } catch (error) {
      if (error instanceof SourcePreviewError)
        return c.json(
          { error: error.message, code: error.code },
          error.code === 'source-preview-unavailable' ? 404 : 502,
        )
      return c.json(
        { error: 'Could not start the original HTML preview', code: 'source-preview-start-failed' },
        502,
      )
    }
  })
  app.on(['GET', 'HEAD'], '/api/blobs/:hash/:filename', async (c) => {
    let filename: string
    try {
      filename = decodeURIComponent(c.req.param('filename'))
    } catch {
      return c.json({ error: 'File not found' }, 404)
    }
    const file = await blob(c.req.param('hash'), filename, c.req.query('download') === '1')
    if (!file) return c.json({ error: 'File not found' }, 404)
    const { body, headers } = file
    if (c.req.method === 'HEAD') {
      body.destroy()
      return c.newResponse(null, 200, headers)
    }
    return c.newResponse(Readable.toWeb(body) as ReadableStream, 200, headers)
  })
  app.get('/api/backgrounds/:id', async (c) => {
    const file = await read(`/api/backgrounds/${c.req.param('id')}`, '', false)
    if (!file) return c.json({ error: 'Background not found' }, 404)
    return c.newResponse(Readable.toWeb(file.body) as ReadableStream, 200, file.headers)
  })
  app.get('/api/assets/:id/archive', async (c) => {
    const file = await read(`/api/assets/${c.req.param('id')}/archive`, '', true)
    if (!file) return c.json({ error: 'Asset not found' }, 404)
    return c.newResponse(Readable.toWeb(file.body) as ReadableStream, 200, file.headers)
  })
  return { routes: app, uploads }
}
