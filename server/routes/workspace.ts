import { deviceView } from '../../shared/presence.ts'
// The shared state, settings and navigation order.
import { z } from 'zod'
import { Hono } from 'hono'
import { settingsPatchSchema } from '../settings.ts'
import type { AppEnv } from './context.ts'

export const workspaceApi = new Hono<AppEnv>()
  .post('/api/presence', async (c) => {
    const view = deviceView.parse(await c.req.json())
    const { presence } = c.var.app.store
    presence.update(c.var.session, view)
    return c.json(presence.list().filter((other) => other.id !== view.id))
  })
  .delete('/api/presence/:tab', (c) => {
    c.var.app.store.presence.remove(c.var.session, c.req.param('tab'))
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
