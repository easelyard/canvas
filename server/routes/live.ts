// A window's live stream to an asciinema server: the servers Canvas may stream to, the streams an
// account has there, and the one a window streams to. A browser names a server and a stream; the
// credential for the server stays here, and the page its owner visits to claim it is all it sees.
import { z } from 'zod'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { validateRuntimeWindowParams } from './access.ts'
import { LiveApiError } from '../live-api.ts'
import { LiveError } from '../live.ts'
import type { AppEnv } from './context.ts'

const serverSchema = z.object({ url: z.string().trim().min(1).max(500) }).strict()
const actionSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('start'),
      server: z.string().min(1).max(500),
      stream: z
        .string()
        .regex(/^[0-9]+$/u)
        .optional(),
    })
    .strict(),
  z.object({ action: z.literal('stop') }).strict(),
])

/** What the server refused, by the code a browser says in its own language. */
const refusal = (c: Context<AppEnv>, error: unknown) => {
  if (error instanceof LiveError) return c.json({ error: error.message, code: error.reason }, 409)
  if (error instanceof LiveApiError)
    return c.json({ error: error.message, code: 'live-refused', status: error.status }, 502)
  throw error
}

export const liveApi = new Hono<AppEnv>()
  .get('/api/live/servers', (c) => {
    const service = c.var.app.options.live
    if (!service) return c.json({ error: 'Live streaming unavailable' }, 404)
    return c.json({ servers: service.servers() })
  })
  .post('/api/live/servers', async (c) => {
    const service = c.var.app.options.live
    if (!service) return c.json({ error: 'Live streaming unavailable' }, 404)
    const request = serverSchema.parse(await c.req.json())
    try {
      return c.json({ server: service.addServer(request.url) })
    } catch {
      return c.json({ error: 'Use an http or https server URL', code: 'live-server-invalid' }, 400)
    }
  })
  .delete('/api/live/servers/:server', (c) => {
    const service = c.var.app.options.live
    if (!service) return c.json({ error: 'Live streaming unavailable' }, 404)
    try {
      service.removeServer(c.req.param('server'))
    } catch (error) {
      return refusal(c, error)
    }
    return c.json({ ok: true })
  })
  /** The page its owner visits to claim the credential Canvas made for a server. */
  .post('/api/live/servers/:server/authorize', (c) => {
    const service = c.var.app.options.live
    if (!service) return c.json({ error: 'Live streaming unavailable' }, 404)
    try {
      return c.json(service.authorize(c.req.param('server')))
    } catch (error) {
      return refusal(c, error)
    }
  })
  /** Another credential for a server, for its owner to claim again: the link comes with it. */
  .post('/api/live/servers/:server/reset', (c) => {
    const service = c.var.app.options.live
    if (!service) return c.json({ error: 'Live streaming unavailable' }, 404)
    try {
      return c.json(service.reset(c.req.param('server')))
    } catch (error) {
      return refusal(c, error)
    }
  })
  /** Whether the claim was made: asked while the dialog waits, until it is. */
  .get('/api/live/servers/:server/authorization', async (c) => {
    const service = c.var.app.options.live
    if (!service) return c.json({ error: 'Live streaming unavailable' }, 404)
    try {
      return c.json(await service.verify(c.req.param('server')))
    } catch (error) {
      return refusal(c, error)
    }
  })
  /** The account's streams, newest first, whose id or URL begins with the prefix. */
  .get('/api/live/servers/:server/streams', async (c) => {
    const service = c.var.app.options.live
    if (!service) return c.json({ error: 'Live streaming unavailable' }, 404)
    try {
      const prefix = c.req.query('prefix') ?? ''
      return c.json({ streams: await service.streams(c.req.param('server'), prefix) })
    } catch (error) {
      if (error instanceof LiveApiError && error.status === 401)
        return c.json({ error: error.message, code: 'live-unauthorized' }, 401)
      return refusal(c, error)
    }
  })
  .post(
    '/api/runtimes/:runtimeId/spaces/:space/windows/:window/live',
    validateRuntimeWindowParams,
    async (c) => {
      const { store, options } = c.var.app
      const { runtimeId, space, window: windowId } = c.req.valid('param')
      const service = options.live
      if (!service) return c.json({ error: 'Live streaming unavailable' }, 404)
      const request = actionSchema.parse(await c.req.json())
      const { runtime } = store.requireRuntime(runtimeId)
      switch (request.action) {
        case 'start':
          // A window is recorded or streamed, never both: the record control leaves the stream out
          // while it does, and the server refuses one that gets past it.
          if (options.recordings?.current(runtime.id, windowId))
            return c.json({ error: 'This window is being recorded', code: 'recording-active' }, 409)
          try {
            return c.json(
              await service.start(
                runtime,
                { runtimeId: runtime.id, spaceId: space, windowId },
                request.server,
                request.stream,
              ),
            )
          } catch (error) {
            return refusal(c, error)
          }
        case 'stop':
          return c.json(await service.stop(runtime.id, windowId))
      }
    },
  )
