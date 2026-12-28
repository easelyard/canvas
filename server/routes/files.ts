// Files, media links, uploads and downloads.
import { Readable } from 'node:stream'
import { Hono } from 'hono'
import { z } from 'zod'
import { mediaPath } from '../../shared/blob-url.ts'
import { receiveFile } from '../canvas-files.ts'
import { requireFileBytes, requireSession } from './access.ts'
import type { AppEnv } from './context.ts'
import { fileQuerySchema, storedFilesSchema } from './schemas.ts'

export const mediaApi = new Hono<AppEnv>().post('/api/media-tickets', async (c) => {
  const { path, download } = z
    .object({ path: z.string().regex(mediaPath), download: z.boolean().optional() })
    .strict()
    .parse(await c.req.json())
  const ticket = await c.var.app.mediaTickets.create(path, c.var.session, download)
  return ticket ? c.json(ticket) : c.json({ error: 'Media not found' }, 404)
})

export const mediaPublicApi = new Hono<AppEnv>().on(
  ['GET', 'HEAD'],
  '/api/media/:ticket',
  async (c) => {
    const response = await c.var.app.mediaTickets.open(
      c.req.param('ticket'),
      c.req.method,
      c.req.header('range'),
    )
    return response || c.json({ error: 'Media link expired' }, 404)
  },
)

export const filesApi = new Hono<AppEnv>()
  .post('/api/notes/:note/file-references', async (c) => {
    const { store } = c.var.app
    const input = z
      .object({ files: storedFilesSchema })
      .strict()
      .parse(await c.req.json())
    const noteId = c.req.param('note')
    if (store.automation.noteHeld(noteId))
      return c.json({ error: 'Note is being edited by automation' }, 409)
    const assets = store.contents.referenceNoteFiles(noteId, input.files)
    return assets ? c.json(assets) : c.json({ error: 'Note or file not found' }, 404)
  })
  .on(
    ['GET', 'HEAD'],
    [
      '/api/blobs/:hash/:filename',
      '/api/downloads/:ticket',
      '/api/backgrounds/:id',
      '/api/assets/:id/archive',
    ],
    async (c) => {
      const path = new URL(c.req.url).pathname
      const file = await c.var.app.mediaFiles.read(path, c.var.session, false)
      if (!file) return c.json({ error: 'File not found' }, 404)
      const { body, headers } = file
      if (c.req.method === 'HEAD') {
        body.destroy()
        return c.body(null, 200, headers)
      }
      return c.body(Readable.toWeb(body) as ReadableStream, 200, headers)
    },
  )

export const filesUploadApi = new Hono<AppEnv>()
  .put('/api/uploads/:token', requireSession, requireFileBytes, async (c) => {
    const { uploads } = c.var.app
    const status = await uploads.receive(c.req.param('token'), c.var.session, c.req.raw)
    return status === 204
      ? c.body(null, 204)
      : c.json({ error: status === 404 ? 'Upload expired' : 'Upload failed' }, status)
  })
  .post('/api/notes/:note/files', requireSession, requireFileBytes, async (c) => {
    const { store, assets } = c.var.app
    const noteId = c.req.param('note')
    if (store.automation.noteHeld(noteId))
      return c.json({ error: 'Note is being edited by automation' }, 409)
    if (!store.canvases.hasNote(noteId)) return c.json({ error: 'Note not found' }, 404)
    const input = fileQuerySchema.parse(c.req.query())
    return c.json(
      await receiveFile(store, assets, c.req.raw, {
        input,
        context: { noteId },
        valid: () => store.canvases.hasNote(noteId) && !store.automation.noteHeld(noteId),
        session: c.var.session,
      }),
      201,
    )
  })
