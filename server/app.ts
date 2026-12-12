import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { allowedOrigin, bearerToken } from './auth.ts'
import type { Account } from './account.ts'
import { BackgroundError } from './backgrounds.ts'
import { Store, type Connection } from './state.ts'
import type { TerminalManager } from './terminals.ts'
import { WriteOrder } from './write-order.ts'
import type { AppOptions, RouteContext } from './routes/context.ts'
import { authRoutes } from './routes/auth.ts'
import { assetRoutes } from './routes/assets.ts'
import { automationRoutes } from './routes/automation.ts'
import { canvasRoutes } from './routes/canvases.ts'
import { connectionRoutes } from './routes/connections.ts'
import { eventRoutes } from './routes/events.ts'
import { fileRoutes, mediaRoutes } from './routes/files.ts'
import { liveRoutes } from './routes/live.ts'
import { recordingRoutes } from './routes/recording.ts'
import { windowRoutes } from './routes/windows.ts'
import { workspaceRoutes } from './routes/workspace.ts'
import { requireSession } from './routes/access.ts'

export type { Account } from './account.ts'

export function createApp(
  store: Store,
  account: Account,
  terminals: TerminalManager,
  options: AppOptions = {},
) {
  const app = new Hono()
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
  const auth = authRoutes(context)
  const media = mediaRoutes(context)
  const canvases = canvasRoutes(context)
  const assets = assetRoutes(context)
  const files = fileRoutes(context)
  const windows = windowRoutes(context)
  const jsonBodyLimit = bodyLimit({
    maxSize: 1024 * 1024,
    onError: (c) => c.json({ error: 'Request too large' }, 413),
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

  const api = new Hono()
  const publicApi = new Hono()
  publicApi.post('/api/connect/pair', async (c) => {
    const connection = store.connectionForToken(bearerToken(c.req.header('authorization')))
    if (!connection || connection.transport !== 'connect')
      return c.json({ error: 'Connection token is invalid' }, 401)
    return c.json({ connectionId: connection.id, name: connection.name })
  })
  publicApi.route('/', auth.publicRoutes)
  publicApi.route('/', media.publicRoutes)

  const protectedApi = new Hono()
  protectedApi.use('*', requireSession(store))
  protectedApi.use('*', jsonRequest)
  protectedApi.use('*', jsonBodyLimit)
  protectedApi.route('/', auth.protectedRoutes)
  protectedApi.route('/', connectionRoutes(context))
  protectedApi.route('/', workspaceRoutes(context))
  protectedApi.route('/', eventRoutes(context))
  protectedApi.route('/', canvases.routes)
  protectedApi.route('/', assets.routes)
  protectedApi.route('/', files.routes)
  protectedApi.route('/', windows.routes)
  protectedApi.route('/', recordingRoutes(context))
  protectedApi.route('/', liveRoutes(context))
  protectedApi.route('/', automationRoutes(context))
  protectedApi.route('/', media.protectedRoutes)

  const uploads = new Hono()
  uploads.route('/', assets.uploads)
  uploads.route('/', files.uploads)
  uploads.route('/', windows.uploads)

  const imageUploads = new Hono()
  imageUploads.route('/', canvases.imageUploads)

  api.route('/', publicApi)
  api.route('/', uploads)
  api.route('/', imageUploads)
  api.route('/', protectedApi)
  app.route('/', api)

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

async function jsonRequest(c: import('hono').Context, next: () => Promise<void>) {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    const contentType = c.req.header('content-type')?.toLowerCase() || ''
    if (!contentType.startsWith('application/json')) return c.json({ error: 'JSON required' }, 415)
  }
  return next()
}
