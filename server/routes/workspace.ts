// The shared state, settings and navigation order.
import { z } from 'zod'
import { Hono } from 'hono'
import { idPattern } from '../../shared/ids.ts'
import { deviceReport } from '../../shared/presence.ts'
import { settingsPatchSchema } from '../settings.ts'
import type { AppEnv } from './context.ts'

const deviceId = z.string().regex(idPattern('device'))
const historyQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().positive().max(200).optional(),
})

export const workspaceApi = new Hono<AppEnv>()
  .post('/api/presence', async (c) => {
    const report = deviceReport.parse(await c.req.json())
    if (!c.var.app.store.presence.update(c.var.session, report))
      return c.json({ error: 'Device stream unavailable' }, 409)
    return c.json({ ok: true })
  })
  .post('/api/devices/:id/logout', (c) => {
    const id = deviceId.parse(c.req.param('id'))
    const { access } = c.var.app.store
    if (access.sessionDevice(c.var.session) === id)
      return c.json({ error: 'Use sign out on this device' }, 400)
    access.signOutDevice(id)
    return c.json({ ok: true })
  })
  .get('/api/devices/:id/history', (c) => {
    const id = deviceId.parse(c.req.param('id'))
    const { before, limit } = historyQuery.parse(c.req.query())
    return c.json(c.var.app.store.presence.history(id, before, limit))
  })
  .delete('/api/devices/signed-out', (c) => {
    const id = deviceId.optional().parse(c.req.query('id'))
    c.var.app.store.presence.clear({ signedOut: true, id })
    return c.json({ ok: true })
  })
  .delete('/api/devices/:id/history', (c) => {
    c.var.app.store.presence.clear(deviceId.parse(c.req.param('id')))
    return c.json({ ok: true })
  })
  .get('/api/state', (c) => {
    const { store } = c.var.app
    return c.json(store.snapshot())
  })
  .get('/api/settings', (c) => {
    const { store } = c.var.app
    return c.json(store.settings())
  })
  .patch('/api/settings', async (c) => {
    const { store } = c.var.app
    return c.json(store.updateSettings(settingsPatchSchema.parse(await c.req.json())))
  })
  .patch('/api/navigation-order/:kind', async (c) => {
    const { store } = c.var.app
    const kind = z.enum(['canvases', 'connections']).parse(c.req.param('kind'))
    const { ids } = z
      .object({ ids: z.array(z.string().min(1).max(200)).max(1000) })
      .strict()
      .parse(await c.req.json())
    return c.json(store.updateNavigationOrder(kind, ids))
  })
