// Connections: their resources, web forwarding and settings.
import { z } from 'zod'
import { Hono } from 'hono'
import {
  connectionSchema,
  connectionKey,
  runtimeSchema,
  type Connection,
  type Runtime,
} from '../state.ts'
import { idPattern } from '../../shared/ids.ts'
import * as runtimes from '../runtimes.ts'
import { validateConnection } from '../source-command.ts'
import { closeRuntimeConnections } from '../source-connections.ts'
import type { RouteContext } from './context.ts'
import { connectionProbeSchema } from './schemas.ts'
import { connectTransport } from '../connect-transport.ts'

export function connectionRoutes({ store, terminals, options, getConnection }: RouteContext) {
  const app = new Hono()
  app.post('/api/urls', async (c) => {
    const value = z
      .object({
        connectionId: z.string().regex(idPattern('connection')),
        url: z.string().max(8192),
      })
      .strict()
      .parse(await c.req.json())
    const opened = options.openUrl?.(getConnection(value.connectionId), value.url, c.get('session'))
    return opened ? c.json(opened) : c.json({ error: 'Web forwarding is unavailable' }, 503)
  })
  app.get('/api/resources', async (c) => {
    const resources = await Promise.all(
      store.list<Runtime>('runtime').map(async (item) => {
        const { runtime } = store.requireRuntime(item.id)
        const read = await runtimes.listResources(runtime)
        const listed = options.completionReads?.projectResources(runtime, read) || read
        const withOpenProgress = runtimes.withProgress(listed, terminals.progress(runtime.id))
        options.watchers?.answered(withOpenProgress)
        return withOpenProgress
      }),
    )
    return c.json({ runtimes: resources })
  })
  app.post('/api/connections/probe', async (c) =>
    c.json(
      await runtimes.probeConnectionRuntime(
        connectionProbeSchema.parse(await c.req.json()),
        c.req.raw.signal,
      ),
    ),
  )
  app.post('/api/connections', async (c) => {
    const s = connectionSchema.parse(await c.req.json())
    if (s.id) return c.json({ error: 'ID is assigned by the server' }, 400)
    validateConnection({ ...s, id: 'new' } as Connection)
    const saved = store.put('connection', s)
    const token = store.issueConnectionToken(saved.id)
    return c.json({ ...saved, ...(saved.transport === 'connect' ? { token } : {}) }, 201)
  })
  app.post('/api/connections/:id/runtimes', async (c) => {
    const connection = getConnection(c.req.param('id'))
    const input = runtimeSchema.omit({ id: true, connectionId: true }).parse(await c.req.json())
    const runtime = store.createRuntime({ ...input, connectionId: connection.id })
    options.watchers?.sync()
    return c.json(runtime, 201)
  })
  app.patch('/api/runtimes/:id', async (c) => {
    const id = c.req.param('id')
    const current = store.get<Runtime>('runtime', id)
    if (!current) return c.json({ error: 'Runtime not found' }, 404)
    const input = runtimeSchema.omit({ id: true, connectionId: true }).parse(await c.req.json())
    const { runtime } = store.requireRuntime(id)
    await terminals.closeRuntime(id, async () => {
      await closeRuntimeConnections(id)
      store.updateRuntime({ ...runtime, ...input, id })
    })
    options.watchers?.sync()
    return c.json({ ...current, ...input })
  })
  app.delete('/api/runtimes/:id', async (c) => {
    const id = c.req.param('id')
    if (!store.get<Runtime>('runtime', id)) return c.json({ error: 'Runtime not found' }, 404)
    await terminals.closeRuntime(id, async () => {
      await closeRuntimeConnections(id)
      store.remove('runtime', id)
    })
    options.watchers?.sync()
    return c.json({ ok: true })
  })
  app.patch('/api/connections/:id', async (c) => {
    const id = c.req.param('id')
    const patch = await c.req.json()
    const previous = getConnection(id)
    const s = connectionSchema.parse({
      ...previous,
      ...patch,
      id,
    })
    validateConnection(s as Connection)
    let updated = s
    if (connectionKey({ ...s, id }) !== connectionKey(previous)) {
      try {
        await terminals.closeConnection(id, async () => {
          connectTransport.closeConnection(id)
          await options.closeOpenBridge?.(id)
          await closeRuntimeConnections(id)
          // A name-only edit may have completed while the old connection closed.
          updated = store.put(
            'connection',
            connectionSchema.parse({ ...getConnection(id), ...patch, id }),
          )
        })
      } finally {
        // Saved, the edit has the connection watched anew; failed, its released watch opens again.
        options.watchers?.sync()
      }
    } else updated = store.put('connection', s)
    return c.json(updated)
  })
  app.delete('/api/connections/:id', async (c) => {
    const id = c.req.param('id')
    getConnection(id)
    await terminals.closeConnection(id, async () => {
      connectTransport.closeConnection(id)
      await options.closeOpenBridge?.(id)
      await closeRuntimeConnections(id)
      store.revokeConnectionToken(id)
      store.remove('connection', id)
    })
    return c.json({ ok: true })
  })
  return app
}
