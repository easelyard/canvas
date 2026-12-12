// Automation as people control it: the page's sessions and each one's timeline, trust, grants,
// the answers to prompts, and the windows a person keeps to themselves.
import { z } from 'zod'
import { Hono } from 'hono'
import { automationTrusts } from '../../shared/automation.ts'
import { idPattern } from '../../shared/ids.ts'
import { defaultPageSize, maxPageSize } from '../../shared/paging.ts'
import type { RouteContext } from './context.ts'

const windowSchema = z.object({
  runtimeId: z.string().regex(idPattern('runtime')),
  windowId: z.string().min(1).max(300),
})

export function automationRoutes({ options }: RouteContext) {
  const app = new Hono()
  const automation = options.automation
  if (!automation) return app
  const pageSchema = z.object({
    size: z.coerce.number().int().min(1).max(maxPageSize).default(defaultPageSize),
    page: z.coerce.number().int().min(1).optional(),
  })
  app.get('/api/automation/sessions', (c) =>
    c.json(automation.sessions(pageSchema.parse(c.req.query()))),
  )
  app.get('/api/automation/sessions/:id', (c) => {
    const session = automation.sessionView(c.req.param('id'))
    return session ? c.json(session) : c.json({ error: 'Session not found' }, 404)
  })
  app.post('/api/automation/prompts/:id', async (c) => {
    const { answer } = z
      .object({ answer: z.enum(['deny', 'once', 'session', 'trust-read', 'trust-readwrite']) })
      .strict()
      .parse(await c.req.json())
    return automation.answer(c.req.param('id'), answer)
      ? c.json({ ok: true })
      : c.json({ error: 'The request is no longer waiting' }, 404)
  })
  app.patch('/api/automation/sessions/:id', async (c) => {
    const { trust } = z
      .object({ trust: z.enum(automationTrusts) })
      .strict()
      .parse(await c.req.json())
    return automation.setTrust(c.req.param('id'), trust)
      ? c.json({ ok: true })
      : c.json({ error: 'Session not found' }, 404)
  })
  app.post('/api/automation/sessions/:id/end', (c) =>
    automation.revoke(c.req.param('id'))
      ? c.json({ ok: true })
      : c.json({ error: 'Session not found' }, 404),
  )
  // History is what the page keeps of sessions that ended: a person forgets one, or all of it.
  app.delete('/api/automation/history', (c) => c.json({ deleted: automation.forgetHistory() }))
  app.delete('/api/automation/sessions/:id', (c) =>
    automation.forget(c.req.param('id'))
      ? c.json({ ok: true })
      : c.json({ error: 'Session not found' }, 404),
  )
  // What a session may do on a window, as a person sets it there: nothing, read it, or take it.
  app.put('/api/automation/sessions/:id/grant', async (c) => {
    const { access, ...window } = windowSchema
      .extend({ access: z.enum(['read', 'take']).nullable() })
      .strict()
      .parse(await c.req.json())
    return (await automation.setGrant(c.req.param('id'), window, access))
      ? c.json({ ok: true })
      : c.json({ error: 'Session not found' }, 404)
  })
  app.post('/api/automation/sessions/:id/revoke-grant', async (c) => {
    const { access, ...window } = windowSchema
      .extend({ access: z.enum(['read', 'take']) })
      .strict()
      .parse(await c.req.json())
    automation.revokeGrant(c.req.param('id'), window, access)
    return c.json({ ok: true })
  })
  // 收回 enters it too: a person keeps the window, and any takeover of it ends.
  app.post('/api/automation/exclusive', async (c) => {
    const { exclusive, ...window } = windowSchema
      .extend({ exclusive: z.boolean() })
      .strict()
      .parse(await c.req.json())
    automation.setExclusive(window, exclusive)
    return c.json({ ok: true })
  })
  return app
}
