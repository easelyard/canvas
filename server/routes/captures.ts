// Captured applications: stopping one ends its capture, as its own window would.
import { Hono } from 'hono'
import type { AppEnv } from './context.ts'

export const capturesApi = new Hono<AppEnv>().post('/api/captured-apps/:id/stop', async (c) => {
  const stopped = c.var.app.options.stopCapture?.(c.req.param('id'), c.var.session)
  return stopped ? c.json({ ok: true }) : c.json({ error: 'Captured application unavailable' }, 404)
})
