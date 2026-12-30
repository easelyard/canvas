// Connections: their runtimes, web forwarding, readiness and settings.
import { RequestError } from '../errors.ts'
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
import { ConnectionOffline } from '../connect.ts'
import * as runtimes from '../runtimes.ts'
import { readMark } from '../sequence.ts'
import { validateConnection } from '../connection-command.ts'
import { runtimeIdentity } from '../../shared/connection-endpoint.ts'
import type { AppEnv, RouteContext } from './context.ts'

async function snapshotRuntimeTopology(
  app: RouteContext,
  runtime: Parameters<typeof runtimes.snapshot>[0],
) {
  const { store, terminals, completionReads, watchers } = app
  const read = await runtimes.snapshot(runtime)
  const current = store.resolveRuntime(runtime.id)?.runtime
  if (!current || connectionKey(current) !== connectionKey(runtime)) return
  const listed = completionReads.projectTopology(runtime, read)
  const listing = runtimes.publicTopology(
    runtimes.withProgress(
      runtimes.topology(store, runtime, listed),
      terminals.progress(runtime.id),
    ),
  )
  watchers.answered(listing)
  return listing
}

export const connectionsApi = new Hono<AppEnv>()
  .post('/api/urls', async (c) => {
    const { store, urlForwards } = c.var.app
    const value = z
      .object({
        connectionId: z.string().regex(idPattern('connection')),
        url: z.string().max(8192),
      })
      .strict()
      .parse(await c.req.json())
    const connection = store.requireConnection(value.connectionId)
    return c.json(urlForwards.open(connection, value.url, c.var.session))
  })
  .post('/api/topology/refresh', (c) => {
    c.var.app.watchers.refreshAll()
    return c.body(null, 204)
  })
  .get('/api/runtimes/:id/topology', async (c) => {
    const { store } = c.var.app
    const { runtime } = store.requireRuntime(c.req.param('id'))
    const listing = await snapshotRuntimeTopology(c.var.app, runtime)
    if (!listing) throw new RequestError(409, 'Runtime changed while reading topology')
    return c.json(listing)
  })
  .post('/api/connections', async (c) => {
    const { store } = c.var.app
    const input = connectionSchema.parse(await c.req.json())
    if (input.id) return c.json({ error: 'ID is assigned by the server' }, 400)
    if (!store.allowedTransports.includes(input.transport))
      return c.json({ error: 'Transport disabled by server' }, 403)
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
    const { store } = c.var.app
    const connection = store.requireConnection(c.req.param('id'))
    const input = runtimeInputSchema.parse(await c.req.json())
    return c.json(store.saveRuntime({ ...input, connectionId: connection.id }), 201)
  })
  .post('/api/connections/:id/reset-pairing', async (c) => {
    const { store, terminals, watchers, closeConnection } = c.var.app
    const { id, transport } = store.requireConnection(c.req.param('id'))
    if (!store.allowedTransports.includes('connect') || transport !== 'connect')
      return c.json({ error: 'Canvas Connect required' }, 400)
    await terminals.closeConnection(id, () => closeConnection(id))
    const code = store.access.issuePairingCode(id)
    // The machine's watches ended with its links, and nothing saved here has them made again.
    watchers.sync()
    return c.json({ code })
  })
  .post('/api/connections/:id/probe', async (c) => {
    const { store } = c.var.app
    const connection = store.requireConnection(c.req.param('id'))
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
  .post('/api/runtimes/:id/start', async (c) => {
    const { store, watchers } = c.var.app
    const { runtime } = store.requireRuntime(c.req.param('id'))
    let listing
    try {
      listing = await watchers.start(
        runtime,
        (target, signal) => runtimes.startRuntime(target, signal),
        (target) => snapshotRuntimeTopology(c.var.app, target),
      )
    } catch (error) {
      if (error instanceof RequestError) throw error
      if (error instanceof ConnectionOffline) throw new RequestError(409, error.message)
      throw new RequestError(
        502,
        error instanceof Error ? error.message : 'Failed to start runtime',
      )
    }
    if (!listing) throw new RequestError(409, 'Runtime changed while starting')
    return c.json(listing)
  })
  .patch('/api/runtimes/:id', async (c) => {
    const { store, terminals } = c.var.app
    const id = c.req.param('id')
    const input = runtimeInputSchema.parse(await c.req.json())
    const current = store.get<Runtime>('runtime', id)
    if (!current) return c.json({ error: 'Runtime not found' }, 404)
    const updated = { ...current, ...input }
    if (runtimeIdentity(current) !== runtimeIdentity(updated)) {
      await terminals.closeRuntime(id, () => {
        // A rename can complete while the previous endpoint is closing.
        const latest = store.get<Runtime>('runtime', id)
        if (!latest) throw new RequestError(404, 'Runtime not found')
        if (updated.name === current.name) updated.name = latest.name
        store.saveRuntime(updated)
      })
    } else if (updated.name !== current.name) store.saveRuntime(updated)
    return c.json(updated)
  })
  .delete('/api/runtimes/:id', async (c) => {
    const { store, terminals } = c.var.app
    const id = c.req.param('id')
    if (!store.get<Runtime>('runtime', id)) return c.json({ error: 'Runtime not found' }, 404)
    await terminals.closeRuntime(id, async () => {
      store.removeRuntime(id)
    })
    return c.json({ ok: true })
  })
  .patch('/api/connections/:id', async (c) => {
    const { store, terminals, closeConnection } = c.var.app
    const id = c.req.param('id')
    const patch = await c.req.json<object>()
    const previous = store.requireConnection(id)
    const input = { ...connectionSchema.parse({ ...previous, ...patch, id }), id }
    if (
      input.transport !== previous.transport &&
      !store.allowedTransports.includes(input.transport)
    )
      return c.json({ error: 'Transport disabled by server' }, 403)
    validateConnection(input)
    if (connectionKey(input) !== connectionKey(previous)) {
      await terminals.closeConnection(id, () => {
        // Closing command sockets breaks herdr watches, which would record an incidental loss.
        store.automation.end((session) => session.connectionId === id, 'changed')
        return closeConnection(id)
      })
    }
    // Saved once the old connection released, so a name-only edit racing the close still wins.
    const updated = store.saveConnection(
      connectionSchema.parse({ ...store.requireConnection(id), ...patch, id }),
    )
    if (previous.transport !== 'connect' && updated.transport === 'connect')
      return c.json({ ...updated, code: store.access.issuePairingCode(id) })
    return c.json(updated)
  })
  .delete('/api/connections/:id', async (c) => {
    const { store, terminals, closeConnection } = c.var.app
    const id = c.req.param('id')
    store.requireConnection(id)
    await terminals.closeConnection(id, async () => {
      store.automation.end((session) => session.connectionId === id, 'connection')
      await closeConnection(id)
      store.removeConnection(id)
    })
    return c.json({ ok: true })
  })
