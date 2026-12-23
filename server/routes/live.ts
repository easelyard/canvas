// A window's live stream to an asciinema server: the servers Canvas may stream to, the streams an
// account has there, and the one a window streams to. A browser names a server and a stream; the
// credential for the server stays here, and the page its owner visits to claim it is all it sees.
import { z } from 'zod'
import { Hono } from 'hono'
import { validateTerminalParams } from './access.ts'
import { LiveApiError } from '../live-api.ts'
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

export const liveApi = new Hono<AppEnv>()
  .get('/api/live/servers', (c) => {
    const { live } = c.var.app
    return c.json({ servers: live.servers() })
  })
  .post('/api/live/servers', async (c) => {
    const { live } = c.var.app
    const request = serverSchema.parse(await c.req.json())
    try {
      return c.json({ server: live.addServer(request.url) })
    } catch {
      return c.json({ error: 'Use an http or https server URL', code: 'live-server-invalid' }, 400)
    }
  })
  .delete('/api/live/servers/:server', (c) => {
    const { live } = c.var.app
    live.removeServer(c.req.param('server'))
    return c.json({ ok: true })
  })
  /** The page its owner visits to claim the credential Canvas made for a server. */
  .post('/api/live/servers/:server/authorize', (c) => {
    const { live } = c.var.app
    return c.json(live.authorize(c.req.param('server')))
  })
  /** Another credential for a server, for its owner to claim again: the link comes with it. */
  .post('/api/live/servers/:server/reset', (c) => {
    const { live } = c.var.app
    return c.json(live.reset(c.req.param('server')))
  })
  /** Whether the claim was made: asked while the dialog waits, until it is. */
  .get('/api/live/servers/:server/authorization', async (c) => {
    const { live } = c.var.app
    return c.json(await live.verify(c.req.param('server')))
  })
  /** The account's streams, newest first, whose id or URL begins with the prefix. */
  .get('/api/live/servers/:server/streams', async (c) => {
    const { live } = c.var.app
    try {
      const prefix = c.req.query('prefix') ?? ''
      return c.json({ streams: await live.streams(c.req.param('server'), prefix) })
    } catch (error) {
      if (error instanceof LiveApiError && error.status === 401)
        return c.json({ error: error.message, code: 'live-unauthorized' }, 401)
      throw error
    }
  })
  .post('/api/terminals/:terminalId/live', validateTerminalParams, async (c) => {
    const { store, live, recordings } = c.var.app
    const { terminalId } = c.req.valid('param')
    const request = actionSchema.parse(await c.req.json())
    store.directory.require(terminalId)
    switch (request.action) {
      case 'start':
        // A window is recorded or streamed, never both: the record control leaves the stream out
        // while it does, and the server refuses one that gets past it.
        if (recordings.current(terminalId))
          return c.json({ error: 'This terminal is being recorded', code: 'recording-active' }, 409)
        return c.json(await live.start(terminalId, request.server, request.stream))
      case 'stop':
        return c.json(await live.stop(terminalId))
    }
  })
