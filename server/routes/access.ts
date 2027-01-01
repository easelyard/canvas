import type { MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { bearerToken } from '../auth.ts'
import { idPattern } from '../../shared/ids.ts'
import { z } from 'zod'
import { backgroundContentType } from '../backgrounds.ts'
import { zValidator } from '@hono/zod-validator'
import type { AppEnv } from './context.ts'

/** A session does anything; a personal access token only reads. */
export const requireSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = bearerToken(c.req.header('authorization'))
  const { access } = c.var.app.store
  if (!access.mayRead(session)) return c.json({ error: 'Please sign in' }, 401)
  if (!['GET', 'HEAD'].includes(c.req.method) && !access.hasSession(session))
    return c.json({ error: 'This token is read-only' }, 403)
  c.set('session', session)
  return next()
}

/** Interactive sessions only: personal access tokens cannot access these routes. */
export const requireInteractiveSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.var.app.store.access.hasSession(c.var.session))
    return c.json({ error: 'This token is read-only' }, 403)
  return next()
}

export const requireFileBytes: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.header('content-type') !== 'application/octet-stream')
    return c.json({ error: 'File bytes required' }, 415)
  return next()
}

export const requireBackgroundImage: MiddlewareHandler<AppEnv> = async (c, next) => {
  backgroundContentType(c.req.header('content-type'))
  return next()
}

export const requireJson: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json'))
    return c.json({ error: 'JSON required' }, 415)
  return next()
}

/** The protected API speaks JSON; reads and preflights carry no body. */
export const requireJsonBody: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (
    !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) &&
    !c.req.header('content-type')?.toLowerCase().startsWith('application/json')
  )
    return c.json({ error: 'JSON required' }, 415)
  return next()
}

const limitJson = (maxSize: number) =>
  bodyLimit({
    maxSize,
    onError: (c) => c.json({ error: 'Request too large' }, 413),
  })

const ordinary = limitJson(1024 * 1024)
const editor = limitJson(3 * 1024 * 1024) // Two 200k-character texts, including JSON escapes.
/** A whole terminal paste can be a megabyte before JSON escaping. */
const paste = limitJson(4 * 1024 * 1024)
export const jsonBodyLimit: MiddlewareHandler = (c, next) =>
  (c.req.method === 'POST' && /^\/api\/terminals\/[^/]+\/paste$/u.test(c.req.path)
    ? paste
    : c.req.method === 'PATCH' &&
        /^\/api\/(?:notes\/[^/]+|terminals\/[^/]+\/composer)$/u.test(c.req.path)
      ? editor
      : ordinary)(c, next)

export const validateTerminalParams = zValidator(
  'param',
  z.object({
    terminalId: z.string().regex(idPattern('terminal')),
  }),
  (result) => {
    if (!result.success) throw result.error
  },
)
