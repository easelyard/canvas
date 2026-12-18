// Runtime-owned windows, panes, composers and files.
import { z } from 'zod'
import { Hono } from 'hono'
import { requireFileBytes, requireSession, validateRuntimeWindowParams } from './access.ts'
import { receiveFile } from '../canvas-files.ts'
import { composerKey, connectionKey, type Store } from '../state.ts'
import * as runtimes from '../runtimes.ts'
import { refreshRuntime } from '../runtime-follow.ts'
import { parseWriteMark, reconcileText } from '../write-order.ts'
import type { AppEnv } from './context.ts'
import {
  nameSchema,
  createWindowSchema,
  createSpaceSchema,
  paneContextSchema,
  paneActionSchema,
  composerSchema,
  connectionPathSchema,
  storedFilesSchema,
} from './schemas.ts'
import { MAX_CHECKED_PATHS } from '../../shared/window-content.ts'
import { LAYOUT_TOKEN_MAX } from '../../shared/pane-context.ts'
import { idPattern } from '../../shared/ids.ts'
import { AssetConflict } from '../asset-records.ts'

const runtime = (store: Store, id: string) => store.requireRuntime(id).runtime
const windowTarget = (c: { req: { param(name: string): string } }) => ({
  runtimeId: c.req.param('runtimeId'),
  windowId: c.req.param('window'),
})
const runtimePath = '/api/runtimes/:runtimeId'
const windowPath = `${runtimePath}/spaces/:space/windows/:window`

const taken = { error: 'Terminal under automation control' }
const composerWriteSchema = composerSchema.extend({ base: composerSchema.shape.content })

export const windowsApi = new Hono<AppEnv>()
  .patch(`${runtimePath}/windows/:window/composer`, async (c) => {
    const { store, order } = c.var.app
    const target = windowTarget(c)
    const mark = parseWriteMark(c.req.header('canvas-write'))
    const resource = `composer/${composerKey(target)}`
    if (!store.acceptsWindow(target)) return c.json({ error: 'Window not found' }, 404)
    const { base, content } = composerWriteSchema.parse(await c.req.json())
    if (store.automation.takeover(target)) return c.json(taken, 409)
    if (!order.fresh(mark, resource, ['content']).length)
      return c.json(store.currentComposer(target))
    const merged = reconcileText('composer', base, content, store.composer(target)?.content ?? '')
    const view = store.updateComposer(target, composerSchema.shape.content.parse(merged))
    order.record(mark, resource, ['content'])
    return c.json(view)
  })
  .post(`${runtimePath}/windows/:window/composer/file-references`, async (c) => {
    const { store } = c.var.app
    const { files } = z
      .object({ files: storedFilesSchema })
      .strict()
      .parse(await c.req.json())
    const target = windowTarget(c)
    if (store.automation.takeover(target)) return c.json(taken, 409)
    const assets = store.referenceComposerFiles(target, files)
    return assets ? c.json(assets) : c.json({ error: 'Window or file not found' }, 404)
  })
  .get(`${windowPath}/pane-map`, async (c) => {
    const { store, terminals } = c.var.app
    const session = c.var.session
    const result = await terminals.paneMap(
      runtime(store, c.req.param('runtimeId')),
      c.req.param('space'),
      c.req.param('window'),
    )
    if (!store.hasSession(session)) return c.json({ error: 'Please sign in' }, 401)
    return result ? c.json(result) : c.json({ error: 'Open this window first' }, 409)
  })
  .post(`${windowPath}/pane-context`, async (c) => {
    const { store, terminals } = c.var.app
    const session = c.var.session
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
    const result = await terminals.paneContext(
      runtime(store, c.req.param('runtimeId')),
      c.req.param('space'),
      c.req.param('window'),
      point,
    )
    if (!store.hasSession(session)) return c.json({ error: 'Please sign in' }, 401)
    return c.json({ pane: result || null })
  })
  .post(`${windowPath}/pane-action`, validateRuntimeWindowParams, async (c) => {
    const { store, terminals } = c.var.app
    const { runtimeId, space, window: windowId } = c.req.valid('param')
    const { pane, command } = z
      .object({ pane: paneContextSchema, command: paneActionSchema })
      .strict()
      .parse(await c.req.json())
    const terminal = runtime(store, runtimeId)
    const connection = connectionKey(terminal)
    const session = c.var.session
    const authorized = () => {
      const current = store.resolveRuntime(terminal.id)?.runtime
      return store.hasSession(session) && !!current && connectionKey(current) === connection
    }
    await terminals.paneAction(
      terminal,
      space,
      windowId,
      { ...pane, name: '' },
      command,
      authorized,
    )
    refreshRuntime(terminal)
    if (command.action === 'close') {
      const listing = await runtimes.listResources(terminal)
      if (
        listing.status === 'online' &&
        !listing.spaces.some((space) => space.windows.some((window) => window.id === windowId))
      )
        store.removeWindowReferences(terminal, [windowId])
    }
    return c.json({ ok: true })
  })
  .post(`${windowPath}/files/check`, async (c) => {
    const { options } = c.var.app
    const { paths } = z
      .object({ paths: z.array(connectionPathSchema).min(1).max(MAX_CHECKED_PATHS) })
      .strict()
      .parse(await c.req.json())
    if (!options.windowFiles) return c.json({ error: 'Window not found' }, 404)
    const files = await options.windowFiles.check(
      c.req.param('runtimeId'),
      paths,
      c.var.session,
      c.req.raw.signal,
    )
    return c.json({ files: Object.fromEntries(files) })
  })
  .post(`${windowPath}/files/open`, async (c) => {
    const { options } = c.var.app
    const { path } = z
      .object({ path: connectionPathSchema })
      .strict()
      .parse(await c.req.json())
    if (!options.windowFiles) return c.json({ error: 'Window not found' }, 404)
    return c.json(
      await options.windowFiles.open(
        c.req.param('runtimeId'),
        c.req.param('window'),
        path,
        c.var.session,
        c.req.raw.signal,
      ),
    )
  })
  .post(`${windowPath}/files/save`, async (c) => {
    const { options } = c.var.app
    const { paths, to, replace } = z
      .object({
        paths: z.array(connectionPathSchema).min(1).max(MAX_CHECKED_PATHS),
        to: z.string().regex(idPattern('asset')).optional(),
        replace: z.boolean().optional(),
      })
      .strict()
      .parse(await c.req.json())
    if (!options.windowFiles) return c.json({ error: 'Window not found' }, 404)
    try {
      return c.json(
        await options.windowFiles.save(
          c.req.param('runtimeId'),
          c.req.param('window'),
          paths,
          c.var.session,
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
  .post(`${runtimePath}/spaces`, async (c) => {
    const { store } = c.var.app
    const { name, sourceSpaceId, referenceWindowId } = createSpaceSchema.parse(await c.req.json())
    const target = runtime(store, c.req.param('runtimeId'))
    const created = await runtimes.createSpace(target, name, sourceSpaceId, referenceWindowId)
    return c.json({ ...created, terminalId: store.terminalId(target.id, created.windowId) }, 201)
  })
  .patch(`${runtimePath}/spaces/:space`, async (c) => {
    const { store } = c.var.app
    const { name } = nameSchema.parse(await c.req.json())
    await runtimes.renameSpace(runtime(store, c.req.param('runtimeId')), c.req.param('space'), name)
    return c.json({ ok: true })
  })
  .delete(`${runtimePath}/spaces/:space`, async (c) => {
    const { store } = c.var.app
    const terminal = runtime(store, c.req.param('runtimeId'))
    const windows = await runtimes.closeSpace(terminal, c.req.param('space'))
    store.removeWindowReferences(terminal, windows)
    return c.json({ ok: true })
  })
  .post(`${runtimePath}/spaces/:space/windows`, async (c) => {
    const { store } = c.var.app
    const { name, referenceWindowId } = createWindowSchema.parse(await c.req.json())
    const target = runtime(store, c.req.param('runtimeId'))
    const created = await runtimes.createWindow(
      target,
      c.req.param('space'),
      name,
      referenceWindowId,
    )
    return c.json({ ...created, terminalId: store.terminalId(target.id, created.windowId) }, 201)
  })
  .patch(`${windowPath}`, async (c) => {
    const { store } = c.var.app
    const { name } = nameSchema.parse(await c.req.json())
    await runtimes.renameWindow(
      runtime(store, c.req.param('runtimeId')),
      c.req.param('space'),
      c.req.param('window'),
      name,
    )
    return c.json({ ok: true })
  })
  .delete(`${windowPath}`, async (c) => {
    const { store } = c.var.app
    const terminal = runtime(store, c.req.param('runtimeId'))
    const windowId = c.req.param('window')
    await runtimes.closeWindow(terminal, c.req.param('space'), windowId)
    store.removeWindowReferences(terminal, [windowId])
    return c.json({ ok: true })
  })

// Composer file bytes are not JSON; the route guards its own session and body type.
export const windowsUploadApi = new Hono<AppEnv>().post(
  `${runtimePath}/windows/:window/composer/files`,
  requireSession,
  requireFileBytes,
  async (c) => {
    const { store, options } = c.var.app
    const target = windowTarget(c)
    if (store.automation.takeover(target)) return c.json(taken, 409)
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
        () => store.acceptsWindow(target) && !store.automation.takeover(target),
        c.req.raw,
        c.var.session,
      ),
      201,
    )
  },
)
