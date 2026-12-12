// The HTTP app: one typed environment, public and protected APIs, uploads, and errors.
import { Hono } from 'hono'
import { z } from 'zod'
import { allowedOrigin, bearerToken } from './auth.ts'
import type { Account } from './account.ts'
import { BackgroundError } from './backgrounds.ts'
import { Store, type Connection } from './state.ts'
import type { TerminalManager } from './terminals.ts'
import { WriteOrder } from './write-order.ts'
import type { AppEnv, AppOptions, RouteContext } from './routes/context.ts'
import { jsonBodyLimit, requireJsonBody, requireSession } from './routes/access.ts'
import { authApi, authPublicApi } from './routes/auth.ts'
import { connectionsApi } from './routes/connections.ts'
import { workspaceApi } from './routes/workspace.ts'
import { eventsApi } from './routes/events.ts'
import { canvasesApi, canvasImageUploadApi } from './routes/canvases.ts'
import { assetsApi, assetsUploadApi } from './routes/assets.ts'
import { filesApi, filesUploadApi, mediaApi, mediaPublicApi } from './routes/files.ts'
import { windowsApi, windowsUploadApi } from './routes/windows.ts'
import { recordingApi } from './routes/recording.ts'
import { liveApi } from './routes/live.ts'
import { automationApi } from './routes/automation.ts'
import { capturesApi } from './routes/captures.ts'

export type { Account } from './account.ts'

export function createApp(
  store: Store,
  account: Account,
  terminals: TerminalManager,
  options: AppOptions = {},
) {
  const app = new Hono<AppEnv>()
  const origins = options.allowedOrigins || new Set<string>()
  const context: RouteContext = {
    store,
    account,
    terminals,
    options,
    order: new WriteOrder(),
    origins,
    getConnection(id: string) {
      const connection = store.get<Connection>('connection', id)
      if (!connection) throw new Error('Connection not found')
      return connection
    },
  }

  // Every API handler reaches its services through the one typed environment, and only /api.
  app.use('/api/*', async (c, next) => {
    c.set('app', context)
    await next()
  })
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    const origin = c.req.header('origin')
    if (origin && !allowedOrigin(origin, new URL(c.req.url).origin, origins))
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
  publicApi.post('/api/connect/pair', async (c) => {
    // One token per connection, whatever brought its machine up: the token says who it is.
    const connection = store.connectionForToken(bearerToken(c.req.header('authorization')))
    if (!connection) return c.json({ error: 'Connection token is invalid' }, 401)
    return c.json({ connectionId: connection.id, name: connection.name })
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

  app.onError((error, c) => {
    if (error instanceof BackgroundError) return c.json({ error: error.message }, error.status)
    if (error instanceof z.ZodError)
      return c.json(
        {
          error: error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; '),
        },
        400,
      )
    return c.json({ error: error.message }, 400)
  })
  return app
}
