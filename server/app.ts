// The HTTP app: one typed environment, public and protected APIs, uploads, and errors.
import { Hono } from 'hono'
import { z } from 'zod'
import { allowedOrigin, bearerToken, PasswordAttempts } from './auth.ts'
import { cliPayload } from './cli-payload.ts'
import { MediaFiles } from './media-files.ts'
import { MediaTickets } from './media.ts'
import { jsonBodyLimit, requireJson, requireJsonBody, requireSession } from './routes/access.ts'
import { assetsApi, assetsUploadApi } from './routes/assets.ts'
import { authApi, authPublicApi } from './routes/auth.ts'
import { automationApi } from './routes/automation.ts'
import { canvasesApi, canvasImageUploadApi } from './routes/canvases.ts'
import { capturesApi } from './routes/captures.ts'
import { connectionsApi } from './routes/connections.ts'
import type { AppEnv, AppServices, RouteContext } from './routes/context.ts'
import { answerError } from './routes/errors.ts'
import { eventsApi } from './routes/events.ts'
import { filesApi, filesUploadApi, mediaApi, mediaPublicApi } from './routes/files.ts'
import { liveApi } from './routes/live.ts'
import { previewsApi } from './routes/previews.ts'
import { recordingApi } from './routes/recording.ts'
import { windowsApi, windowsUploadApi } from './routes/windows.ts'
import { workspaceApi } from './routes/workspace.ts'
import { WriteOrder } from './write-order.ts'

export function createApp(services: AppServices) {
  const { store, allowedOrigins } = services
  const mediaFiles = new MediaFiles(services)
  const context: RouteContext = {
    ...services,
    order: new WriteOrder(),
    passwordAttempts: new PasswordAttempts(),
    mediaFiles,
    mediaTickets: new MediaTickets(
      (session) => store.access.hasSession(session),
      (path, session, download) => mediaFiles.read(path, session, download),
      allowedOrigins,
    ),
  }
  const app = new Hono<AppEnv>()

  // Every API handler reaches its services through the one typed environment, and only /api.
  app.use('/api/*', async (c, next) => {
    c.set('app', context)
    await next()
  })
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    const origin = c.req.header('origin')
    if (origin && !allowedOrigin(origin, new URL(c.req.url).origin, allowedOrigins))
      return c.json({ error: 'Request origin rejected' }, 403)
    if (origin) {
      c.header('Access-Control-Allow-Origin', origin)
      c.header('Vary', 'Origin')
      c.header(
        'Access-Control-Expose-Headers',
        'Content-Length, Content-Disposition, Content-Range, Accept-Ranges',
      )
    }
    if (c.req.method === 'OPTIONS') {
      c.header('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS')
      c.header('Access-Control-Allow-Headers', 'Authorization, Canvas-Write, Content-Type, Range')
      c.header('Access-Control-Max-Age', '600')
      return c.body(null, 204)
    }
    await next()
  })

  const publicApi = new Hono<AppEnv>()
  // The same public program as SSH installs. A pairing code is only sent to /pair.
  publicApi.get('/api/cli/canvas.mjs', async (c) => {
    const { bytes, hash } = await cliPayload()
    c.header('Content-Type', 'application/octet-stream')
    c.header('X-Canvas-SHA256', hash)
    return c.body(new Uint8Array(bytes))
  })
  publicApi.post('/api/connect/pair', requireJson, jsonBodyLimit, async (c) => {
    const { connectionId } = z
      .object({ connectionId: z.string().min(1).optional() })
      .parse(await c.req.json())
    const paired = store.access.redeemPairingCode(
      bearerToken(c.req.header('authorization')),
      connectionId,
    )
    if (!paired) return c.json({ error: 'Pairing code is invalid or expired' }, 401)
    if (paired === 'conflict') return c.json({ error: 'Machine already paired' }, 409)
    return c.json(paired)
  })
  publicApi.route('/', authPublicApi)
  publicApi.route('/', mediaPublicApi)

  const protectedApi = new Hono<AppEnv>()
  protectedApi.use('/api/*', requireSession)
  protectedApi.use('/api/*', requireJsonBody)
  protectedApi.use('/api/*', jsonBodyLimit)
  protectedApi.route('/', authApi)
  protectedApi.route('/', connectionsApi)
  protectedApi.route('/', workspaceApi)
  protectedApi.route('/', eventsApi)
  protectedApi.route('/', canvasesApi)
  protectedApi.route('/', assetsApi)
  protectedApi.route('/', filesApi)
  protectedApi.route('/', windowsApi)
  protectedApi.route('/', recordingApi)
  protectedApi.route('/', liveApi)
  protectedApi.route('/', automationApi)
  protectedApi.route('/', capturesApi)
  protectedApi.route('/', mediaApi)
  protectedApi.route('/', previewsApi)

  // Uploads guard themselves, byte requests are not JSON, and each upload has its own limit.
  const uploads = new Hono<AppEnv>()
  uploads.route('/', assetsUploadApi)
  uploads.route('/', filesUploadApi)
  uploads.route('/', windowsUploadApi)
  const imageUploads = new Hono<AppEnv>()
  imageUploads.route('/', canvasImageUploadApi)

  app.route('/', publicApi)
  app.route('/', uploads)
  app.route('/', imageUploads)
  app.route('/', protectedApi)

  app.onError(answerError)
  return app
}
