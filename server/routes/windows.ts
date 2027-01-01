// Runtime-owned windows, panes, composers and files.
import { z } from 'zod'
import { RequestError } from '../errors.ts'
import { Hono, type Context } from 'hono'
import { requireFileBytes, requireSession, validateTerminalParams } from './access.ts'
import { receiveFile } from '../canvas-files.ts'
import { receiveInboxAsset, receiveInboxFile, receivePaste } from '../terminal-delivery.ts'
import { editorAuthority } from '../connection-command.ts'
import { sanitizeEditorAuthority } from '../../shared/editor-target.ts'
import { connectionKey } from '../model.ts'
import type { Store } from '../state.ts'
import * as runtimes from '../runtimes.ts'
import { refreshRuntime } from '../runtime-follow.ts'
import { parseWriteMark } from '../write-order.ts'
import type { AppEnv } from './context.ts'
import {
  nameSchema,
  createWindowSchema,
  paneContextSchema,
  paneActionSchema,
  composerSchema,
  connectionPathSchema,
  fileQuerySchema,
  storedFilesSchema,
} from './schemas.ts'
import { MAX_CHECKED_PATHS } from '../../shared/window-content.ts'
import { LAYOUT_TOKEN_MAX } from '../../shared/pane-context.ts'
import { idPattern } from '../../shared/ids.ts'

const runtime = (store: Store, id: string) => store.requireRuntime(id).runtime
const runtimePath = '/api/runtimes/:runtimeId'
const terminalPath = '/api/terminals/:terminalId'
const reference = (store: Store, runtimeId: string, id?: string) => {
  if (!id) return
  const tab = store.directory.require(id)
  if (tab.runtimeId !== runtimeId) throw new RequestError(404, 'Terminal not found')
  return tab
}
const taken = { error: 'Terminal under automation control' }
const textQuery = z.object({ lines: z.coerce.number().int().min(0).max(100_000).optional() })
const composerWriteSchema = composerSchema.extend({ base: composerSchema.shape.content })

export const windowsApi = new Hono<AppEnv>()
  .post(`${terminalPath}/paste`, async (c) => {
    const { terminals } = c.var.app
    await receivePaste(terminals, c.req.param('terminalId'), await c.req.json())
    return c.body(null, 204)
  })
  .post(`${terminalPath}/inbox/asset`, async (c) => {
    const { store, assets } = c.var.app
    const { assetId } = z
      .object({ assetId: z.string().min(1).max(100) })
      .strict()
      .parse(await c.req.json())
    return c.json(
      await receiveInboxAsset(store, assets, c.req.param('terminalId'), assetId, c.req.raw.signal),
      201,
    )
  })
  .patch(`${terminalPath}/composer`, async (c) => {
    const { store, order } = c.var.app
    const target = { terminalId: c.req.param('terminalId') }
    const mark = parseWriteMark(c.req.header('canvas-write'))
    const subject = `composer/${target.terminalId}`
    if (!store.directory.find(target.terminalId)) return c.json({ error: 'Window not found' }, 404)
    const text = composerWriteSchema.parse(await c.req.json())
    if (store.automation.takeover(target)) return c.json(taken, 409)
    if (!order.fresh(mark, subject, ['content']).length)
      return c.json(store.answer(store.contents.currentComposer(target)))
    const current = store.contents.composer(target)?.content ?? ''
    const merged = order.merge(mark, subject, 'composer', text, current)
    const view = store.contents.updateComposer(target, composerSchema.shape.content.parse(merged))
    order.record(mark, subject, ['content'], text)
    return c.json(store.answer(view))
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
    if (!store.access.mayRead(session)) return c.json({ error: 'Please sign in' }, 401)
    return result ? c.json(result) : c.json({ error: 'Open this window first' }, 409)
  })
  /** What its active pane shows, with this many lines above the screen, as plain text. */
  .get(`${terminalPath}/text`, validateTerminalParams, async (c) => {
    const { automation } = c.var.app
    const { lines } = textQuery.parse(c.req.query())
    const { terminalId } = c.req.valid('param')
    return c.json(await automation.terminalText(terminalId, lines, c.req.raw.signal))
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
    const { windowFiles } = c.var.app
    const { candidates } = z
      .object({
        candidates: z
          .array(z.array(connectionPathSchema).min(1))
          .min(1)
          .refine((candidates) => candidates.flat().length <= MAX_CHECKED_PATHS),
      })
      .strict()
      .parse(await c.req.json())
    const files = await windowFiles.check(
      c.req.param('terminalId'),
      candidates,
      c.var.session,
      c.req.raw.signal,
    )
    return c.json({ files })
  })
  .post(`${terminalPath}/files/open`, async (c) => {
    const { windowFiles } = c.var.app
    const { path } = z
      .object({ path: connectionPathSchema })
      .strict()
      .parse(await c.req.json())
    return c.json(
      await windowFiles.open(c.req.param('terminalId'), path, c.var.session, c.req.raw.signal),
    )
  })
  .post(`${terminalPath}/files/save`, async (c) => {
    const { windowFiles } = c.var.app
    const { paths, to, replace } = z
      .object({
        paths: z.array(connectionPathSchema).min(1).max(MAX_CHECKED_PATHS),
        to: z.string().regex(idPattern('asset')).optional(),
        replace: z.boolean().optional(),
      })
      .strict()
      .parse(await c.req.json())
    return c.json(
      await windowFiles.save(
        c.req.param('terminalId'),
        paths,
        c.var.session,
        { to, replace },
        c.req.raw.signal,
      ),
    )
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
  c: Context<AppEnv>,
) {
  if (connectionKey(runtime(store, target.id)) !== connectionKey(target))
    throw new RequestError(409, 'Runtime changed')
  return c.json(
    { terminalId: store.directory.register(target.id, spaceId, tabId, name || '') },
    201,
  )
}

// Composer file bytes are not JSON; the route guards its own session and body type.
export const windowsUploadApi = new Hono<AppEnv>()
  .post(`${terminalPath}/inbox`, requireSession, requireFileBytes, async (c) => {
    const { store } = c.var.app
    const query = z
      .object({ name: z.string().min(1), size: z.coerce.number().int().nonnegative() })
      .strict()
      .parse(c.req.query())
    const body = c.req.raw.body
    const bytes = async function* () {
      if (!body) return
      const reader = body.getReader()
      try {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) return
          yield chunk.value
        }
      } finally {
        await reader.cancel().catch(() => {})
      }
    }
    const file = { name: query.name, size: query.size }
    return c.json(
      await receiveInboxFile(store, c.req.param('terminalId'), file, bytes(), c.req.raw.signal),
      201,
    )
  })
  .post(`${terminalPath}/composer/files`, requireSession, requireFileBytes, async (c) => {
    const { store, assets } = c.var.app
    const target = { terminalId: c.req.param('terminalId') }
    if (store.automation.takeover(target)) return c.json(taken, 409)
    if (!store.directory.find(target.terminalId)) return c.json({ error: 'Window not found' }, 404)
    const input = fileQuerySchema.parse(c.req.query())
    return c.json(
      await receiveFile(store, assets, c.req.raw, {
        input,
        context: { composer: target },
        valid: () =>
          !!store.directory.find(target.terminalId) && !store.automation.takeover(target),
        session: c.var.session,
      }),
      201,
    )
  })
