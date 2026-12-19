// Automation as people control it: the page's sessions and each one's timeline, preset, grants,
// the answers to prompts, and the windows a person keeps to themselves.
import { z } from 'zod'
import { Hono } from 'hono'
import { automationPresets } from '../../shared/automation.ts'
import { permissions } from '../../shared/operations.ts'
import { idPattern } from '../../shared/ids.ts'
import { defaultPageSize, maxPageSize } from '../../shared/paging.ts'
import type { AppEnv } from './context.ts'

const windowSchema = z.object({
  terminalId: z.string().regex(idPattern('terminal')),
})

const pageSchema = z.object({
  size: z.coerce.number().int().min(1).max(maxPageSize).default(defaultPageSize),
  page: z.coerce.number().int().min(1).optional(),
})

export const automationApi = new Hono<AppEnv>()
  .get('/api/automation/sessions', (c) => {
    const automation = c.var.app.options.automation
    if (!automation) return c.json({ error: 'Automation unavailable' }, 404)
    return c.json(automation.sessions(pageSchema.parse(c.req.query())))
  })
  .get('/api/automation/sessions/:id', (c) => {
    const automation = c.var.app.options.automation
    if (!automation) return c.json({ error: 'Automation unavailable' }, 404)
    const session = automation.sessionView(c.req.param('id'))
    return session ? c.json(session) : c.json({ error: 'Session not found' }, 404)
  })
  .post('/api/automation/prompts/:id', async (c) => {
    const automation = c.var.app.options.automation
    if (!automation) return c.json({ error: 'Automation unavailable' }, 404)
    const { answer } = z
      .object({ answer: z.enum(['deny', 'once', 'session', 'preset-view', 'preset-unsafe']) })
      .strict()
      .parse(await c.req.json())
    return automation.answer(c.req.param('id'), answer)
      ? c.json({ ok: true })
      : c.json({ error: 'The request is no longer waiting' }, 404)
  })
  .patch('/api/automation/sessions/:id', async (c) => {
    const automation = c.var.app.options.automation
    if (!automation) return c.json({ error: 'Automation unavailable' }, 404)
    const { preset } = z
      .object({ preset: z.enum(automationPresets) })
      .strict()
      .parse(await c.req.json())
    return automation.setPreset(c.req.param('id'), preset)
      ? c.json({ ok: true })
      : c.json({ error: 'Session not found' }, 404)
  })
  .put('/api/automation/sessions/:id/rule', async (c) => {
    const service = c.var.app.options.automation
    const { scope, rules } = z
      .object({
        scope: z.string().min(1).max(500).optional(),
        rules: z
          .array(
            z
              .object({
                operation: z.enum(permissions),
                decision: z.enum(['allow', 'ask', 'deny']).nullable(),
              })
              .strict(),
          )
          .min(1)
          .max(permissions.length),
      })
      .strict()
      .parse(await c.req.json())
    return (await service?.setRules(c.req.param('id'), scope ?? '', rules))
      ? c.json({ ok: true })
      : c.json({ error: 'Session not found' }, 404)
  })
  .post('/api/automation/edits', async (c) => {
    const service = c.var.app.options.automation
    const edit = z
      .object({
        kind: z.enum(['canvas', 'note']),
        id: z.string().min(1).max(150),
        sessionId: z.string().regex(idPattern('session')),
        undo: z.boolean(),
      })
      .strict()
      .parse(await c.req.json())
    const result = service?.stopEdit(edit)
    return result ? c.json(result) : c.json({ error: 'Edit expired or changed' }, 409)
  })
  .post('/api/automation/sessions/:id/end', (c) => {
    const automation = c.var.app.options.automation
    if (!automation) return c.json({ error: 'Automation unavailable' }, 404)
    return automation.revoke(c.req.param('id'))
      ? c.json({ ok: true })
      : c.json({ error: 'Session not found' }, 404)
  })
  // History is what the page keeps of sessions that ended: a person forgets one, or all of it.
  .delete('/api/automation/history', (c) => {
    const automation = c.var.app.options.automation
    if (!automation) return c.json({ error: 'Automation unavailable' }, 404)
    return c.json({ deleted: automation.forgetHistory() })
  })
  .delete('/api/automation/sessions/:id', (c) => {
    const automation = c.var.app.options.automation
    if (!automation) return c.json({ error: 'Automation unavailable' }, 404)
    return automation.forget(c.req.param('id'))
      ? c.json({ ok: true })
      : c.json({ error: 'Session not found' }, 404)
  })
  // What a session may do on a window, as a person sets it there: nothing, read it, or take it.
  .put('/api/automation/sessions/:id/grant', async (c) => {
    const automation = c.var.app.options.automation
    if (!automation) return c.json({ error: 'Automation unavailable' }, 404)
    const { access, ...window } = windowSchema
      .extend({ access: z.enum(['read', 'take', 'deny']).nullable() })
      .strict()
      .parse(await c.req.json())
    return (await automation.setGrant(c.req.param('id'), window, access))
      ? c.json({ ok: true })
      : c.json({ error: 'Session not found' }, 404)
  })
  .post('/api/automation/sessions/:id/revoke-grant', async (c) => {
    const automation = c.var.app.options.automation
    if (!automation) return c.json({ error: 'Automation unavailable' }, 404)
    const { access, ...window } = windowSchema
      .extend({ access: z.enum(['read', 'take']) })
      .strict()
      .parse(await c.req.json())
    automation.revokeGrant(c.req.param('id'), window, access)
    return c.json({ ok: true })
  })
  // 收回 enters it too: a person keeps the window, and any takeover of it ends.
  .post('/api/automation/exclusive', async (c) => {
    const automation = c.var.app.options.automation
    if (!automation) return c.json({ error: 'Automation unavailable' }, 404)
    const { exclusive, ...window } = windowSchema
      .extend({ exclusive: z.boolean() })
      .strict()
      .parse(await c.req.json())
    return automation.setExclusive(window, exclusive)
      ? c.json({ ok: true })
      : c.json({ error: 'Terminal not found' }, 404)
  })
