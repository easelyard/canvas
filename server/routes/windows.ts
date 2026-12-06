// Native windows: their content, panes, composer, spaces and creation.
import { z } from 'zod'
import { bearerToken } from '../auth.ts'
import { receiveFile } from '../canvas-files.ts'
import { sourceConnectionKey, composerKey, type Source } from '../state.ts'
import * as runtimes from '../runtimes.ts'
import { refreshSource } from '../source-follow.ts'
import { parseWriteMark } from '../write-order.ts'
import type { RouteContext } from './context.ts'
import {
  nameSchema,
  createWindowSchema,
  createSpaceSchema,
  paneContextSchema,
  paneActionSchema,
  composerSchema,
  sourcePathSchema,
  storedFilesSchema,
} from './schemas.ts'
import { MAX_CHECKED_PATHS } from '../../shared/window-content.ts'
import { LAYOUT_TOKEN_MAX } from '../../shared/pane-context.ts'
import { idPattern } from '../../shared/ids.ts'
import { AssetConflict } from '../asset-records.ts'

export function windowRoutes({ app, store, terminals, options, order, source }: RouteContext) {
  const composerTarget = (c: { req: { param(name: string): string } }) => ({
    sourceId: c.req.param('id'),
    windowId: c.req.param('window'),
  })
  app.patch('/api/sources/:id/windows/:window/composer', async (c) => {
    const target = composerTarget(c),
      mark = parseWriteMark(c.req.header('canvas-write')),
      resource = `composer/${composerKey(target)}`
    if (!store.acceptsWindow(target)) return c.json({ error: 'Window not found' }, 404)
    const { content } = composerSchema.parse(await c.req.json())
    if (!order.fresh(mark, resource, ['content']).length)
      return c.json(store.currentComposer(target))
    const view = store.updateComposer(target, content)
    order.record(mark, resource, ['content'])
    return c.json(view)
  })
  app.post('/api/sources/:id/windows/:window/composer/files', async (c) => {
    const target = composerTarget(c)
    if (!store.acceptsWindow(target) || !options.assets)
      return c.json({ error: 'Window not found' }, 404)
    const input = z
      .object({
        filename: z.string().min(1).max(255),
        size: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      })
      .strict()
      .parse(c.req.query())
    return c.json(
      await receiveFile(
        store,
        options.assets,
        input,
        { composer: target },
        () => store.acceptsWindow(target),
        c.req.raw,
        bearerToken(c.req.header('authorization')),
      ),
      201,
    )
  })
  app.post('/api/sources/:id/windows/:window/composer/file-references', async (c) => {
    const input = z
      .object({ files: storedFilesSchema })
      .strict()
      .parse(await c.req.json())
    const assets = store.referenceComposerFiles(composerTarget(c), input.files)
    return assets ? c.json(assets) : c.json({ error: 'Window or file not found' }, 404)
  })
  app.get('/api/sources/:id/spaces/:space/windows/:window/pane-map', async (c) => {
    const connection = source(c.req.param('id')),
      key = sourceConnectionKey(connection)
    const map = await terminals.paneMap(connection, c.req.param('space'), c.req.param('window'))
    if (!store.hasSession(bearerToken(c.req.header('authorization'))))
      return c.json({ error: 'Please sign in' }, 401)
    if (sourceConnectionKey(source(connection.id)) !== key)
      return c.json({ error: 'Connection changed' }, 409)
    return map ? c.json(map) : c.json({ error: 'Open this window first' }, 409)
  })
  app.post('/api/sources/:id/spaces/:space/windows/:window/pane-context', async (c) => {
    const point = z
      .object({
        column: z.number().int().min(0).max(4095),
        row: z.number().int().min(0).max(4095),
        cols: z.number().int().min(1).max(4096),
        rows: z.number().int().min(1).max(4096),
        layout: z.string().min(1).max(LAYOUT_TOKEN_MAX),
      })
      .strict()
      .parse(await c.req.json())
    const connection = source(c.req.param('id')),
      key = sourceConnectionKey(connection)
    const target = await terminals.paneContext(
      connection,
      c.req.param('space'),
      c.req.param('window'),
      point,
    )
    if (!store.hasSession(bearerToken(c.req.header('authorization'))))
      return c.json({ error: 'Please sign in' }, 401)
    if (sourceConnectionKey(source(connection.id)) !== key)
      return c.json({ error: 'Connection changed' }, 409)
    return c.json({ pane: target || null })
  })
  app.post('/api/sources/:id/spaces/:space/windows/:window/pane-action', async (c) => {
    const { pane, command } = z
      .object({ pane: paneContextSchema, command: paneActionSchema })
      .strict()
      .parse(await c.req.json())
    const connection = source(c.req.param('id')),
      key = sourceConnectionKey(connection),
      session = bearerToken(c.req.header('authorization'))
    const authorized = () => {
      const current = store.get<Source>('source', connection.id)
      return store.hasSession(session) && !!current && sourceConnectionKey(current) === key
    }
    const windowId = c.req.param('window')
    await terminals.paneAction(
      connection,
      c.req.param('space'),
      windowId,
      { ...pane, name: '' },
      command,
      authorized,
    )
    // herdr announces no new pane label.
    refreshSource(connection)
    if (command.action === 'close') {
      const after = await runtimes.listResources(connection)
      if (
        after.status === 'online' &&
        !after.spaces.some((space) => space.windows.some((window) => window.id === windowId))
      )
        store.removeWindowReferences(connection, [windowId])
    }
    return c.json({ ok: true })
  })
  app.post('/api/sources/:id/spaces/:space/windows/:window/files/check', async (c) => {
    const { paths } = z
      .object({ paths: z.array(sourcePathSchema).min(1).max(MAX_CHECKED_PATHS) })
      .strict()
      .parse(await c.req.json())
    if (!options.windowFiles) return c.json({ error: 'Window not found' }, 404)
    const files = await options.windowFiles.check(
      source(c.req.param('id')),
      paths,
      bearerToken(c.req.header('authorization')),
      c.req.raw.signal,
    )
    return c.json({ files: Object.fromEntries(files) })
  })
  app.post('/api/sources/:id/spaces/:space/windows/:window/files/open', async (c) => {
    const { path } = z
      .object({ path: sourcePathSchema })
      .strict()
      .parse(await c.req.json())
    if (!options.windowFiles) return c.json({ error: 'Window not found' }, 404)
    return c.json(
      await options.windowFiles.open(
        source(c.req.param('id')),
        c.req.param('window'),
        path,
        bearerToken(c.req.header('authorization')),
        c.req.raw.signal,
      ),
    )
  })
  app.post('/api/sources/:id/spaces/:space/windows/:window/files/save', async (c) => {
    const { paths, to, replace } = z
      .object({
        paths: z.array(sourcePathSchema).min(1).max(MAX_CHECKED_PATHS),
        to: z.string().regex(idPattern('asset')).optional(),
        replace: z.boolean().optional(),
      })
      .strict()
      .parse(await c.req.json())
    if (!options.windowFiles) return c.json({ error: 'Window not found' }, 404)
    try {
      return c.json(
        await options.windowFiles.save(
          source(c.req.param('id')),
          c.req.param('window'),
          paths,
          bearerToken(c.req.header('authorization')),
          { to, replace },
          c.req.raw.signal,
        ),
      )
    } catch (error) {
      if (error instanceof AssetConflict)
        return c.json({ error: error.message, code: 'asset-conflict', paths: error.paths }, 409)
      throw error
    }
  })
  app.post('/api/sources/:id/spaces', async (c) => {
    const { name, sourceSpaceId, referenceWindowId } = createSpaceSchema.parse(await c.req.json())
    return c.json(
      await runtimes.createSpace(source(c.req.param('id')), name, sourceSpaceId, referenceWindowId),
      201,
    )
  })
  app.patch('/api/sources/:id/spaces/:space', async (c) => {
    const { name } = nameSchema.parse(await c.req.json())
    await runtimes.renameSpace(source(c.req.param('id')), c.req.param('space'), name)
    return c.json({ ok: true })
  })
  app.delete('/api/sources/:id/spaces/:space', async (c) => {
    const connection = source(c.req.param('id'))
    const windows = await runtimes.closeSpace(connection, c.req.param('space'))
    store.removeWindowReferences(connection, windows)
    return c.json({ ok: true })
  })
  app.post('/api/sources/:id/spaces/:space/windows', async (c) => {
    const { name, referenceWindowId } = createWindowSchema.parse(await c.req.json())
    return c.json(
      await runtimes.createWindow(
        source(c.req.param('id')),
        c.req.param('space'),
        name,
        referenceWindowId,
      ),
      201,
    )
  })
  app.patch('/api/sources/:id/spaces/:space/windows/:window', async (c) => {
    const { name } = nameSchema.parse(await c.req.json())
    await runtimes.renameWindow(
      source(c.req.param('id')),
      c.req.param('space'),
      c.req.param('window'),
      name,
    )
    return c.json({ ok: true })
  })
  app.delete('/api/sources/:id/spaces/:space/windows/:window', async (c) => {
    const connection = source(c.req.param('id')),
      windowId = c.req.param('window')
    await runtimes.closeWindow(connection, c.req.param('space'), windowId)
    store.removeWindowReferences(connection, [windowId])
    return c.json({ ok: true })
  })
}
