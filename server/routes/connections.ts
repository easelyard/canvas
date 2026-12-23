// Connections: their runtimes, web forwarding, readiness and settings.
import { Hono } from 'hono'
import { z } from 'zod'
import {
  connectionSchema,
  connectionKey,
  runtimeInputSchema,
  type Connection,
  type Runtime,
} from '../model.ts'
import { idPattern } from '../../shared/ids.ts'
import * as runtimes from '../runtimes.ts'
import { readMark } from '../sequence.ts'
import { validateConnection } from '../connection-command.ts'
import { runtimeIdentity } from '../../shared/connection-endpoint.ts'
import type { AppEnv } from './context.ts'

export const connectionsApi = new Hono<AppEnv>()
  .post('/api/urls', async (c) => {
    const { options, getConnection } = c.var.app
    const value = z
      .object({
        connectionId: z.string().regex(idPattern('connection')),
        url: z.string().max(8192),
      })
      .strict()
      .parse(await c.req.json())
    const opened = options.openUrl?.(getConnection(value.connectionId), value.url, c.var.session)
    return opened ? c.json(opened) : c.json({ error: 'Web forwarding is unavailable' }, 503)
  })
  .get('/api/topology', async (c) => {
    const { store, terminals, options } = c.var.app
    const listings = await Promise.all(
      store.list<Runtime>('runtime').map(async (item) => {
        const { runtime } = store.requireRuntime(item.id)
        const read = await runtimes.snapshot(runtime)
        const current = store.resolveRuntime(runtime.id)?.runtime
        if (!current || connectionKey(current) !== connectionKey(runtime)) return
        const listed = options.completionReads?.projectTopology(runtime, read) || read
        const listing = runtimes.publicTopology(
          runtimes.withProgress(
            runtimes.topology(store, runtime, listed),
            terminals.progress(runtime.id),
          ),
        )
        options.watchers?.answered(listing)
        return listing
      }),
    )
    return c.json({ runtimes: listings.filter(Boolean) })
  })
  .post('/api/connections', async (c) => {
    const { store } = c.var.app
    const input = connectionSchema.parse(await c.req.json())
    if (input.id) return c.json({ error: 'ID is assigned by the server' }, 400)
    validateConnection({ ...input, id: 'new' } as Connection)
    const saved = store.saveConnection(input)
    return c.json(
      saved.transport === 'connect'
        ? { ...saved, code: store.access.issuePairingCode(saved.id) }
        : saved,
      201,
    )
  })
  .post('/api/connections/:id/runtimes', async (c) => {
    const { store, options, getConnection } = c.var.app
    const connection = getConnection(c.req.param('id'))
    const input = runtimeInputSchema.parse(await c.req.json())
    const runtime = store.saveRuntime({ ...input, connectionId: connection.id })
    options.watchers?.sync()
    return c.json(runtime, 201)
  })
  .post('/api/connections/:id/reset-pairing', async (c) => {
    const { store, terminals, options, getConnection } = c.var.app
    const { id, transport } = getConnection(c.req.param('id'))
    if (transport !== 'connect') return c.json({ error: 'Canvas Connect required' }, 400)
    await terminals.closeConnection(id, () => options.closeOpenCommands?.(id))
    const code = store.access.issuePairingCode(id)
    options.watchers?.sync()
    return c.json({ code })
  })
  .post('/api/connections/:id/probe', async (c) => {
    const { store, getConnection } = c.var.app
    const connection = getConnection(c.req.param('id'))
    const found = await Promise.all(
      store
        .list<Runtime>('runtime')
        .filter((runtime) => runtime.connectionId === connection.id)
        .map(async (runtime) => {
          const { runtime: joined } = store.requireRuntime(runtime.id)
          const { at: readAt } = readMark()
          return {
            id: runtime.id,
            readAt,
            ...(await runtimes.probeRuntime(joined, c.req.raw.signal)),
          }
        }),
    )
    return c.json({ runtimes: found })
  })
  .patch('/api/runtimes/:id', async (c) => {
    const { store, terminals, options } = c.var.app
    const id = c.req.param('id')
    const input = runtimeInputSchema.parse(await c.req.json())
    const current = store.get<Runtime>('runtime', id)
    if (!current) return c.json({ error: 'Runtime not found' }, 404)
    const updated = { ...current, ...input }
    if (runtimeIdentity(current) !== runtimeIdentity(updated)) {
      await terminals.closeRuntime(id, () => {
        // A rename can complete while the previous endpoint is closing.
        const latest = store.get<Runtime>('runtime', id)
        if (!latest) throw new Error('Runtime not found')
        if (updated.name === current.name) updated.name = latest.name
        store.saveRuntime(updated)
      })
    } else if (updated.name !== current.name) store.saveRuntime(updated)
    options.watchers?.sync()
    return c.json(updated)
  })
  .delete('/api/runtimes/:id', async (c) => {
    const { store, terminals, options } = c.var.app
    const id = c.req.param('id')
    if (!store.get<Runtime>('runtime', id)) return c.json({ error: 'Runtime not found' }, 404)
    await terminals.closeRuntime(id, async () => {
      store.removeRuntime(id)
    })
    options.watchers?.sync()
    return c.json({ ok: true })
  })
  .patch('/api/connections/:id', async (c) => {
    const { store, terminals, options, getConnection } = c.var.app
    const id = c.req.param('id')
    const patch = await c.req.json()
    const previous = getConnection(id)
    const input = { ...connectionSchema.parse({ ...previous, ...patch, id }), id }
    validateConnection(input)
    if (connectionKey(input) !== connectionKey(previous)) {
      await terminals.closeConnection(id, () => {
        // Closing command sockets breaks herdr watches, which would record an incidental loss.
        store.automation.end((session) => session.connectionId === id, 'changed')
        return options.closeOpenCommands?.(id)
      })
    }
    // Saved once the old connection released, so a name-only edit racing the close still wins.
    const updated = store.saveConnection(
      connectionSchema.parse({ ...getConnection(id), ...patch, id }),
    )
    options.watchers?.sync()
    if (previous.transport !== 'connect' && updated.transport === 'connect')
      return c.json({ ...updated, code: store.access.issuePairingCode(id) })
    return c.json(updated)
  })
  .delete('/api/connections/:id', async (c) => {
    const { store, terminals, options, getConnection } = c.var.app
    const id = c.req.param('id')
    getConnection(id)
    await terminals.closeConnection(id, async () => {
      store.automation.end((session) => session.connectionId === id, 'connection')
      await options.closeOpenCommands?.(id)
      store.removeConnection(id)
    })
    return c.json({ ok: true })
  })
