// Session, sign-in and the account.
import { randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import { verifyPassword, bearerToken } from '../auth.ts'
import { accountUsername, accountPassword } from '../account.ts'
import { buildInfo } from '../build-info.ts'
import type { AppEnv, RouteContext } from './context.ts'
import { jsonBodyLimit, requireJson } from './access.ts'

interface LoginAttempts {
  count: number
  until: number
}

// Ten wrong passwords within a minute of the first stop sign-in and account changes until it ends.
// The route modules stay constants; each app keeps its own count.
const loginAttempts = new WeakMap<RouteContext, LoginAttempts>()
const blocked = (app: RouteContext, now: number) => {
  const attempts = loginAttempts.get(app)
  return !!attempts && attempts.until > now && attempts.count >= 10
}
const failed = (app: RouteContext, now: number) => {
  const current = loginAttempts.get(app)
  const withinWindow = current && current.until > now ? current : undefined
  loginAttempts.set(app, {
    count: (withinWindow?.count ?? 0) + 1,
    until: withinWindow?.until ?? now + 60_000,
  })
}

export const authPublicApi = new Hono<AppEnv>()
  .get('/api/session', (c) => {
    const { store, account } = c.var.app
    return c.json({
      authenticated: store.access.hasSession(bearerToken(c.req.header('authorization'))),
      username: account.username,
      server: buildInfo,
    })
  })
  .post('/api/login', requireJson, jsonBodyLimit, async (c) => {
    const { store, account } = c.var.app
    const input = z
      .object({ username: z.string().max(200), password: z.string().max(1024) })
      .parse(await c.req.json())
    const now = Date.now()
    if (blocked(c.var.app, now))
      return c.json({ error: 'Too many attempts. Try again in a minute.' }, 429)
    if (
      input.username !== account.username ||
      !verifyPassword(input.password, account.passwordHash)
    ) {
      failed(c.var.app, now)
      return c.json({ error: 'Incorrect username or password' }, 401)
    }
    loginAttempts.delete(c.var.app)
    const old = bearerToken(c.req.header('authorization'))
    if (old) store.access.removeSession(old)
    const token = randomBytes(32).toString('base64url')
    store.access.addSession(token)
    return c.json({
      authenticated: true,
      username: account.username,
      token,
      expiresAt: Date.now() + 7 * 86400_000,
      server: buildInfo,
    })
  })

export const authApi = new Hono<AppEnv>()
  .post('/api/logout', async (c) => {
    c.var.app.store.access.removeSession(c.var.session)
    return c.json({ ok: true })
  })
  .patch('/api/account', async (c) => {
    const { store, account, options } = c.var.app
    if (!options.updateAccount) return c.json({ error: 'Account settings unavailable' }, 503)
    const input = z
      .object({
        username: accountUsername,
        currentPassword: z.string().min(1).max(1024),
        password: accountPassword.optional(),
      })
      .strict()
      .parse(await c.req.json())
    const now = Date.now()
    if (blocked(c.var.app, now))
      return c.json({ error: 'Too many attempts. Try again in a minute.' }, 429)
    if (!verifyPassword(input.currentPassword, account.passwordHash)) {
      failed(c.var.app, now)
      return c.json({ error: 'Current password is incorrect', code: 'incorrect-password' }, 403)
    }
    options.updateAccount(input.username, input.password)
    loginAttempts.delete(c.var.app)
    if (input.password !== undefined) store.access.removeOtherSessions(c.var.session)
    store.emit('account', account.username)
    return c.json({ username: account.username })
  })
