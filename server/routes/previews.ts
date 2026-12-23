// HTML and Markdown files that came from a machine, previewed from their original directory there.
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { assetPath } from '../asset-records.ts'
import { captureAddress } from '../capture-address.ts'
import type { FileOrigin } from '../model.ts'
import type { AppEnv } from './context.ts'

const apiBase = z.string().max(2048)

/** Previews a file, with its links at the API base the browser says it uses. */
async function preview(c: Context<AppEnv>, origin: FileOrigin | undefined, base: string) {
  let publicBase: string
  try {
    publicBase = captureAddress(base, c.req.header('x-forwarded-prefix'))
  } catch {
    return c.json({ error: 'Invalid Canvas API base', code: 'origin-preview-invalid-base' }, 400)
  }
  return c.json(await c.var.app.originPreviews.open(origin, c.var.session, publicBase))
}

export const previewsApi = new Hono<AppEnv>()
  .post('/api/downloads/:ticket/preview', async (c) => {
    const body = z
      .object({ apiBase })
      .strict()
      .parse(await c.req.json())
    const staged = c.var.app.downloads.staged(c.req.param('ticket'), c.var.session)
    return preview(c, staged?.origin, body.apiBase)
  })
  .post('/api/assets/:id/preview', async (c) => {
    const body = z
      .object({ path: z.string(), version: z.number().int().positive().optional(), apiBase })
      .strict()
      .parse(await c.req.json())
    const { assets } = c.var.app.store
    const file = assets.file(c.req.param('id'), assetPath(body.path), body.version)
    return preview(c, file?.origin, body.apiBase)
  })
