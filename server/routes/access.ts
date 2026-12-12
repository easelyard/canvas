import type { MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { bearerToken } from '../auth.ts'
import type { Store } from '../state.ts'
import { idPattern } from '../../shared/ids.ts'
import { z } from 'zod'
import { backgroundContentType } from '../backgrounds.ts'
import { zValidator } from '@hono/zod-validator'

declare module 'hono' {
  interface ContextVariableMap {
    session: string
  }
}

export const requireSession =
  (store: Store): MiddlewareHandler =>
  async (c, next) => {
    const session = bearerToken(c.req.header('authorization'))
    if (!store.hasSession(session)) return c.json({ error: 'Please sign in' }, 401)
    c.set('session', session)
    return next()
  }

export const requireFileBytes: MiddlewareHandler = async (c, next) => {
  if (c.req.header('content-type') !== 'application/octet-stream')
    return c.json({ error: 'File bytes required' }, 415)
  return next()
}

export const requireBackgroundImage: MiddlewareHandler = async (c, next) => {
  backgroundContentType(c.req.header('content-type'))
  return next()
}

export const requireJson: MiddlewareHandler = async (c, next) => {
  if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json'))
    return c.json({ error: 'JSON required' }, 415)
  return next()
}

export const jsonBodyLimit = bodyLimit({
  maxSize: 1024 * 1024,
  onError: (c) => c.json({ error: 'Request too large' }, 413),
})

export const runtimeWindowParams = z.object({
  runtimeId: z.string().regex(idPattern('runtime')),
  space: z.string().min(1).max(300),
  window: z.string().min(1).max(300),
})

export const validateRuntimeWindowParams = zValidator('param', runtimeWindowParams, (result) => {
  if (!result.success) throw result.error
})
