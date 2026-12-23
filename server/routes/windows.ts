// Runtime-owned windows, panes, composers and files.
import { z } from 'zod'
import { Hono } from 'hono'
import { requireFileBytes, requireSession, validateTerminalParams } from './access.ts'
import { receiveFile } from '../canvas-files.ts'
import { editorAuthority } from '../connection-command.ts'
import { sanitizeEditorAuthority } from '../../shared/editor-target.ts'
import { connectionKey } from '../model.ts'
import type { Store } from '../state.ts'
import * as runtimes from '../runtimes.ts'
import { refreshRuntime } from '../runtime-follow.ts'
import { parseWriteMark, reconcileText } from '../write-order.ts'
import type { AppEnv } from './context.ts'
import {
  nameSchema,
  createWindowSchema,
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
const runtimePath = '/api/runtimes/:runtimeId'
const terminalPath = '/api/terminals/:terminalId'
const reference = (store: Store, runtimeId: string, id?: string) => {
  if (!id) return
  const tab = store.directory.require(id)
  if (tab.runtimeId !== runtimeId) throw new Error('Terminal not found')
  return tab
}
const taken = { error: 'Terminal under automation control' }
const composerWriteSchema = composerSchema.extend({ base: composerSchema.shape.content })

export const windowsApi = new Hono<AppEnv>()
  .patch(`${terminalPath}/composer`, async (c) => {
    const { store, order } = c.var.app
    const target = { terminalId: c.req.param('terminalId') }
    const mark = parseWriteMark(c.req.header('canvas-write'))
    const subject = `composer/${target.terminalId}`
    if (!store.directory.find(target.terminalId)) return c.json({ error: 'Window not found' }, 404)
    const { base, content } = composerWriteSchema.parse(await c.req.json())
    if (store.automation.takeover(target)) return c.json(taken, 409)
    if (!order.fresh(mark, subject, ['content']).length)
      return c.json(store.contents.currentComposer(target))
    const merged = reconcileText(
      'composer',
      base,
      content,
      store.contents.composer(target)?.content ?? '',
    )
    const view = store.contents.updateComposer(target, composerSchema.shape.content.parse(merged))
    order.record(mark, subject, ['content'])
    return c.json(view)
  })
  .post(`${terminalPath}/composer/file-references`, async (c) => {
    const { store } = c.var.app
    const { files } = z
      .object({ files: storedFilesSchema })
      .strict()
      .parse(await c.req.json())
    const target = { terminalId: c.req.param('terminalId') }
    if (store.automation.takeover(target)) return c.json(taken, 409)
    const assets = store.contents.referenceComposerFiles(target, files)
    return assets ? c.json(assets) : c.json({ error: 'Window or file not found' }, 404)
  })
  .get(`${terminalPath}/pane-map`, async (c) => {
    const { store, terminals } = c.var.app
    const session = c.var.session
    store.directory.require(c.req.param('terminalId'))
    const result = await terminals.paneMap(c.req.param('terminalId'))
    if (!store.access.hasSession(session)) return c.json({ error: 'Please sign in' }, 401)
    return result ? c.json(result) : c.json({ error: 'Open this window first' }, 409)
  })
  .post(`${terminalPath}/working-directory`, validateTerminalParams, async (c) => {
    const { store, terminals } = c.var.app
    const { terminalId } = c.req.valid('param')
    const { pane } = z
      .object({ pane: paneContextSchema.optional() })
      .strict()
      .parse(await c.req.json())
    const { connection } = store.requireRuntime(store.directory.require(terminalId).runtimeId)
    const path = await terminals.workingDirectory(terminalId, pane)
    if (!path) return c.json({ error: 'Working directory unavailable' }, 409)
    // The path is still useful for copying when the machine has no SSH endpoint.
    const authority = await editorAuthority(connection)
      .then(sanitizeEditorAuthority)
      .catch(() => undefined)
    if (!store.access.hasSession(c.var.session)) return c.json({ error: 'Please sign in' }, 401)
    if (!store.directory.find(terminalId)) return c.json({ error: 'Terminal changed' }, 409)
    return c.json({ path, authority })
  })
  .post(`${terminalPath}/pane-context`, async (c) => {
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
    const result = await terminals.paneContext(c.req.param('terminalId'), point)
    if (!store.access.hasSession(session)) return c.json({ error: 'Please sign in' }, 401)
    return c.json({ pane: result || null })
  })
  .post(`${terminalPath}/pane-action`, validateTerminalParams, async (c) => {
    const { store, terminals } = c.var.app
    const { terminalId } = c.req.valid('param')
    const { runtimeId } = store.directory.require(terminalId)
    const { pane, command } = z
      .object({ pane: paneContextSchema, command: paneActionSchema })
      .strict()
      .parse(await c.req.json())
    const terminal = runtime(store, runtimeId)
    const connection = connectionKey(terminal)
    const session = c.var.session
    const authorized = () => {
      const current = store.resolveRuntime(terminal.id)?.runtime
      return (
        store.access.hasSession(session) &&
        !!store.directory.find(terminalId) &&
        !!current &&
        connectionKey(current) === connection
      )
    }
    await terminals.paneAction(terminalId, { ...pane, name: '' }, command, authorized)
    refreshRuntime(terminal)
    if (command.action === 'close')
      runtimes.topology(store, terminal, await runtimes.snapshot(terminal))
    return c.json({ ok: true })
  })
  .post(`${terminalPath}/files/check`, async (c) => {
    const { options } = c.var.app
    const { paths } = z
      .object({ paths: z.array(connectionPathSchema).min(1).max(MAX_CHECKED_PATHS) })
      .strict()
      .parse(await c.req.json())
    if (!options.windowFiles) return c.json({ error: 'Window not found' }, 404)
    const files = await options.windowFiles.check(
      c.req.param('terminalId'),
      paths,
      c.var.session,
      c.req.raw.signal,
    )
    return c.json({ files: Object.fromEntries(files) })
  })
  .post(`${terminalPath}/files/open`, async (c) => {
    const { options } = c.var.app
    const { path } = z
      .object({ path: connectionPathSchema })
      .strict()
      .parse(await c.req.json())
    if (!options.windowFiles) return c.json({ error: 'Window not found' }, 404)
    return c.json(
      await options.windowFiles.open(
        c.req.param('terminalId'),
        path,
        c.var.session,
        c.req.raw.signal,
      ),
    )
  })
  .post(`${terminalPath}/files/save`, async (c) => {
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
          c.req.param('terminalId'),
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
    const { name, referenceTerminalId } = createWindowSchema.parse(await c.req.json())
    const target = runtime(store, c.req.param('runtimeId'))
    const from = reference(store, target.id, referenceTerminalId)
    const { spaceId, windowId } = await runtimes.createSpace(
      target,
      name,
      from?.nativeSpaceId,
      from?.nativeTabId,
    )
    return createdTerminal(store, target, spaceId, windowId, '', c)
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
    store.directory.removeNativeTabs(terminal, windows)
    return c.json({ ok: true })
  })
  .post(`${runtimePath}/spaces/:space/terminals`, async (c) => {
    const { store } = c.var.app
    const { name, referenceTerminalId } = createWindowSchema.parse(await c.req.json())
    const target = runtime(store, c.req.param('runtimeId'))
    const from = reference(store, target.id, referenceTerminalId)
    const { spaceId, windowId } = await runtimes.createWindow(
      target,
      c.req.param('space'),
      name,
      from?.nativeTabId,
    )
    return createdTerminal(store, target, spaceId, windowId, name, c)
  })
  .patch(terminalPath, async (c) => {
    const { store } = c.var.app
    const { name } = nameSchema.parse(await c.req.json())
    const tab = store.directory.require(c.req.param('terminalId'))
    await runtimes.renameWindow(
      runtime(store, tab.runtimeId),
      tab.nativeSpaceId,
      tab.nativeTabId,
      name,
    )
    return c.json({ ok: true })
  })
  .delete(terminalPath, async (c) => {
    const { store } = c.var.app
    const id = c.req.param('terminalId')
    const tab = store.directory.require(id)
    await runtimes.closeWindow(runtime(store, tab.runtimeId), tab.nativeSpaceId, tab.nativeTabId)
    store.directory.remove(id)
    return c.json({ ok: true })
  })

function createdTerminal(
  store: Store,
  target: ReturnType<typeof runtime>,
  spaceId: string,
  tabId: string,
  name: string | undefined,
  c: import('hono').Context<AppEnv>,
) {
  if (connectionKey(runtime(store, target.id)) !== connectionKey(target))
    throw new Error('Runtime changed')
  return c.json(
    { terminalId: store.directory.register(target.id, spaceId, tabId, name || '') },
    201,
  )
}

// Composer file bytes are not JSON; the route guards its own session and body type.
export const windowsUploadApi = new Hono<AppEnv>().post(
  `${terminalPath}/composer/files`,
  requireSession,
  requireFileBytes,
  async (c) => {
    const { store, options } = c.var.app
    const target = { terminalId: c.req.param('terminalId') }
    if (store.automation.takeover(target)) return c.json(taken, 409)
    if (!store.directory.find(target.terminalId) || !options.assets)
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
        () => !!store.directory.find(target.terminalId) && !store.automation.takeover(target),
        c.req.raw,
        c.var.session,
      ),
      201,
    )
  },
)
