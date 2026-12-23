// A window's recording: started, stopped, copied, turned into a recording or let run past its cap,
// each at the request of a browser on the window. Every viewer hears of the change on the window's
// channel (recording.ts); the browser that asked is answered with what was saved.
import { z } from 'zod'
import { Hono } from 'hono'
import { validateTerminalParams } from './access.ts'
import { RecordingError } from '../recording.ts'
import type { AppEnv } from './context.ts'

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

export const recordingApi = new Hono<AppEnv>().post(
  '/api/terminals/:terminalId/recording',
  validateTerminalParams,
  async (c) => {
    const { store, options } = c.var.app
    const { terminalId } = c.req.valid('param')
    const recordings = options.recordings
    if (!recordings) return c.json({ error: 'Recording unavailable' }, 404)
    const request = actionSchema.parse(await c.req.json())
    store.directory.require(terminalId)
    switch (request.action) {
      case 'start':
        // A window is recorded or streamed, never both; the record control hides one while the
        // other runs, and the server refuses one that gets past it.
        if (options.live?.current(terminalId))
          return c.json({ error: 'This terminal is being streamed', code: 'live-active' }, 409)
        try {
          await recordings.start(terminalId, request.mode, request.input)
        } catch (error) {
          if (error instanceof RecordingError)
            return c.json({ error: error.message, code: error.reason }, 409)
          throw error
        }
        return c.json({ ok: true })
      case 'stop':
        return c.json(await recordings.stop(terminalId, request.save))
      case 'clip':
        return c.json(await recordings.clip(terminalId))
      case 'convert':
        return c.json({ ok: await recordings.convert(terminalId) })
      case 'unlimited':
        return c.json({ ok: await recordings.unlimited(terminalId) })
    }
  },
)
