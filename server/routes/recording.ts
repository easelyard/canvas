// A window's recording: started, stopped, copied, turned into a recording or let run past its cap,
// each at the request of a browser on the window. Every viewer hears of the change on the window's
// channel (recording.ts); the browser that asked is answered with what was saved.
import { z } from 'zod'
import { RecordingError } from '../recording.ts'
import type { RouteContext } from './context.ts'

const actionSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('start'),
      mode: z.enum(['normal', 'dashcam']),
      input: z.boolean(),
    })
    .strict(),
  z.object({ action: z.literal('stop'), save: z.boolean() }).strict(),
  z.object({ action: z.literal('clip') }).strict(),
  z.object({ action: z.literal('convert') }).strict(),
  z.object({ action: z.literal('unlimited') }).strict(),
])

export function recordingRoutes({ app, options, source }: RouteContext) {
  app.post('/api/sources/:id/spaces/:space/windows/:window/recording', async (c) => {
    const recordings = options.recordings
    if (!recordings) return c.json({ error: 'Recording unavailable' }, 404)
    const request = actionSchema.parse(await c.req.json())
    const connection = source(c.req.param('id')),
      windowId = c.req.param('window')
    switch (request.action) {
      case 'start':
        // A window is recorded or streamed, never both; the record control hides one while the
        // other runs, and the server refuses one that gets past it.
        if (options.live?.current(connection.id, windowId))
          return c.json({ error: 'This window is being streamed', code: 'live-active' }, 409)
        try {
          await recordings.start(
            connection,
            { sourceId: connection.id, spaceId: c.req.param('space'), windowId },
            request.mode,
            request.input,
          )
        } catch (error) {
          if (error instanceof RecordingError)
            return c.json({ error: error.message, code: error.reason }, 409)
          throw error
        }
        return c.json({ ok: true })
      case 'stop':
        return c.json(await recordings.stop(connection.id, windowId, request.save))
      case 'clip':
        return c.json(await recordings.clip(connection.id, windowId))
      case 'convert':
        return c.json({ ok: await recordings.convert(connection.id, windowId) })
      case 'unlimited':
        return c.json({ ok: await recordings.unlimited(connection.id, windowId) })
    }
  })
}
