import type { MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { bearerToken } from '../auth.ts'
import { idPattern } from '../../shared/ids.ts'
import { z } from 'zod'
import { backgroundContentType } from '../backgrounds.ts'
import { zValidator } from '@hono/zod-validator'
import type { AppEnv } from './context.ts'

export const requireSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = bearerToken(c.req.header('authorization'))
  if (!c.var.app.store.hasSession(session)) return c.json({ error: 'Please sign in' }, 401)
  c.set('session', session)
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
export const jsonBodyLimit: MiddlewareHandler = (c, next) =>
  (c.req.method === 'PATCH' &&
    /^\/api\/(?:notes\/[^/]+|runtimes\/[^/]+\/windows\/[^/]+\/composer)$/u.test(c.req.path)
    ? editor
    : ordinary)(c, next)

export const runtimeWindowParams = z.object({
  runtimeId: z.string().regex(idPattern('runtime')),
  space: z.string().min(1).max(300),
  window: z.string().min(1).max(300),
})

export const validateRuntimeWindowParams = zValidator('param', runtimeWindowParams, (result) => {
  if (!result.success) throw result.error
})
