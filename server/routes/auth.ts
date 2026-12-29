// Session, sign-in, the account and its personal access tokens.
import { randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import { accessTokenDays, accessTokenNameMax } from '../../shared/access-tokens.ts'
import { verifyPassword, bearerToken } from '../auth.ts'
import { accountUsername, accountPassword } from '../account.ts'
import { buildInfo } from '../build-info.ts'
import type { AppEnv } from './context.ts'
import { jsonBodyLimit, requireInteractiveSession, requireJson } from './access.ts'

export const authPublicApi = new Hono<AppEnv>()
  .get('/api/session', (c) => {
    const { store, accounts } = c.var.app
    const deviceId = store.access.sessionDevice(bearerToken(c.req.header('authorization')))
    return c.json({
      authenticated: !!deviceId,
      deviceId,
      username: accounts.account.username,
      server: buildInfo,
    })
  })
  .post('/api/login', requireJson, jsonBodyLimit, async (c) => {
    const { store, accounts, passwordAttempts } = c.var.app
    const input = z
      .object({
        username: z.string().max(200),
        password: z.string().max(1024),
        deviceKey: z.uuid().optional(),
      })
      .parse(await c.req.json())
    if (passwordAttempts.blocked)
      return c.json({ error: 'Too many attempts. Try again in a minute.' }, 429)
    const { username, passwordHash } = accounts.account
    if (input.username !== username || !verifyPassword(input.password, passwordHash)) {
      passwordAttempts.failed()
      return c.json({ error: 'Incorrect username or password' }, 401)
    }
    passwordAttempts.succeeded()
    const old = bearerToken(c.req.header('authorization'))
    if (old) store.access.removeSession(old)
    const token = randomBytes(32).toString('base64url')
    const deviceId = store.access.addSession(token, input.deviceKey)
    return c.json({
      authenticated: true,
      username,
      token,
      deviceId,
      server: buildInfo,
    })
  })

export const authApi = new Hono<AppEnv>()
  .post('/api/logout', async (c) => {
    c.var.app.store.access.removeSession(c.var.session)
    return c.json({ ok: true })
  })
  .patch('/api/account', async (c) => {
    const { store, accounts, passwordAttempts } = c.var.app
    const input = z
      .object({
        username: accountUsername,
        currentPassword: z.string().min(1).max(1024),
        password: accountPassword.optional(),
      })
      .strict()
      .parse(await c.req.json())
    if (passwordAttempts.blocked)
      return c.json({ error: 'Too many attempts. Try again in a minute.' }, 429)
    if (!verifyPassword(input.currentPassword, accounts.account.passwordHash)) {
      passwordAttempts.failed()
      return c.json({ error: 'Current password is incorrect', code: 'incorrect-password' }, 403)
    }
    accounts.update(input.username, input.password)
    passwordAttempts.succeeded()
    if (input.password !== undefined) store.access.removeOtherSessions(c.var.session)
    const { username } = accounts.account
    store.emit('account', username)
    return c.json({ username })
  })
  .get('/api/access-tokens', requireInteractiveSession, (c) =>
    c.json(c.var.app.store.access.accessTokens()),
  )
  .post('/api/access-tokens', async (c) => {
    const { name, days } = z
      .object({
        name: z.string().trim().min(1).max(accessTokenNameMax),
        days: z.literal(accessTokenDays),
      })
      .strict()
      .parse(await c.req.json())
    return c.json({ token: c.var.app.store.access.addAccessToken(name, days) }, 201)
  })
  .delete('/api/access-tokens/:id', (c) => {
    c.var.app.store.access.removeAccessToken(c.req.param('id'))
    return c.json({ ok: true })
  })
