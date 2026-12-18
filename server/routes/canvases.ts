// Canvases, their cards, notes, layout and backgrounds.
import { isSystemCanvas } from '../../shared/system-canvases.ts'
import { Hono } from 'hono'
import { requireBackgroundImage, requireSession } from './access.ts'
import { randomBytes } from 'node:crypto'
import { newId } from '../../shared/ids.ts'
import { z } from 'zod'
import {
  canvasSchema,
  defaultNoteLayout,
  isTerminalNode,
  LayoutConflict,
  nodeLayoutSchema,
  type Canvas,
  type Store,
} from '../state.ts'
import { parseWriteMark, reconcileText } from '../write-order.ts'
import { type LayoutField, type LayoutUpdate } from '../../shared/layout.ts'
import {
  DEFAULT_BACKGROUND_OPACITY,
  backgroundContentType,
  validateBackground,
  readBackground,
  storedBackgroundContentType,
} from '../backgrounds.ts'
import type { AppEnv } from './context.ts'
import {
  opacitySchema,
  backgroundOpacitySchema,
  nodeListSchema,
  layoutSchema,
  noteCreateSchema,
  notePatchSchema,
  writtenFields,
  pick,
  canvasPatchSchema,
} from './schemas.ts'

/** A card may only use the id issued for this live window. */
function validReferences(store: Store, nodes: Canvas['nodes']) {
  return nodes.every((node) => {
    if (!isTerminalNode(node)) return true
    const window = store.terminal(node.id)
    return window?.runtimeId === node.runtimeId && window.windowId === node.windowId
  })
}

const standaloneNoteSchema = noteCreateSchema.pick({ title: true, content: true, color: true })

const noteWriteSchema = notePatchSchema
  .extend({ base: z.string().max(200_000).optional() })
  .refine((value) => (value.content === undefined) === (value.base === undefined))

export const canvasesApi = new Hono<AppEnv>()
  .post('/api/notes', async (c) => {
    const value = standaloneNoteSchema.parse(await c.req.json())
    return c.json(
      c.var.app.store.put('note', {
        id: newId('note', randomBytes(12)),
        ...defaultNoteLayout,
        ...value,
      }),
      201,
    )
  })
  .delete('/api/notes/:node', (c) => {
    const { store } = c.var.app,
      id = c.req.param('node')
    if (!store.note(id)) return c.json({ error: 'Note not found' }, 404)
    if (store.noteHeld(id)) return c.json({ error: 'Note is being edited by automation' }, 409)
    store.remove('note', id)
    return c.json({ ok: true })
  })
  .post('/api/canvases', async (c) => {
    const { store } = c.var.app
    const value = canvasSchema.parse(await c.req.json())
    if (value.id) return c.json({ error: 'ID is assigned by the server' }, 400)
    if (!validReferences(store, value.nodes)) return c.json({ error: 'Terminal changed' }, 409)
    return c.json(store.canvasView(store.put('canvas', value)), 201)
  })
  .patch('/api/canvases/:id', async (c) => {
    const { store } = c.var.app
    const id = c.req.param('id')
    if (isSystemCanvas(id)) return c.json({ error: 'System canvases are read-only' }, 403)
    const patch = canvasPatchSchema.parse(await c.req.json())
    const canvas = store.get<Canvas>('canvas', id)
    if (!canvas) return c.json({ error: 'Canvas not found' }, 404)
    return c.json(store.canvasView(store.put('canvas', { ...canvas, ...patch })))
  })
  .delete('/api/canvases/:id', (c) => {
    const { store } = c.var.app
    if (isSystemCanvas(c.req.param('id')))
      return c.json({ error: 'System canvases are read-only' }, 403)
    store.remove('canvas', c.req.param('id'))
    return c.json({ ok: true })
  })
  .post('/api/canvases/:id/nodes', async (c) => {
    const { store } = c.var.app
    const id = c.req.param('id')
    if (isSystemCanvas(id)) return c.json({ error: 'System canvases are read-only' }, 403)
    const { nodes } = nodeListSchema.parse(await c.req.json())
    const canvas = store.get<Canvas>('canvas', id)
    if (!canvas) return c.json({ error: 'Canvas not found' }, 404)
    if (!validReferences(store, nodes)) return c.json({ error: 'Terminal changed' }, 409)
    for (const node of nodes)
      if (!canvas.nodes.some((existing) => existing.id === node.id)) canvas.nodes.push(node)
    return c.json(store.canvasView(store.put('canvas', canvasSchema.parse(canvas))))
  })
  .post('/api/canvases/:id/notes', async (c) => {
    const { store } = c.var.app
    const id = c.req.param('id')
    if (isSystemCanvas(id)) return c.json({ error: 'System canvases are read-only' }, 403)
    const value = noteCreateSchema.parse(await c.req.json())
    const canvas = store.get<Canvas>('canvas', id)
    if (!canvas) return c.json({ error: 'Canvas not found' }, 404)
    const note = {
      id: newId('note', randomBytes(12)),
      type: 'note' as const,
      ...value,
    }
    return c.json(store.canvasView(store.createNoteCard(canvas, note)), 201)
  })
  .post('/api/canvases/:id/references', async (c) => {
    const { store } = c.var.app
    const id = c.req.param('id')
    const input = z
      .object({
        sourceCanvasId: z.string(),
        nodeId: nodeLayoutSchema.shape.id,
        x: nodeLayoutSchema.shape.x.default(80),
        y: nodeLayoutSchema.shape.y.default(80),
      })
      .strict()
      .parse(await c.req.json())
    if (isSystemCanvas(id) || isSystemCanvas(input.sourceCanvasId))
      return c.json({ error: 'System canvases are read-only' }, 403)
    const sourceCanvas = store.get<Canvas>('canvas', input.sourceCanvasId)
    if (!sourceCanvas || !store.get<Canvas>('canvas', id))
      return c.json({ error: 'Canvas not found' }, 404)
    const node = sourceCanvas.nodes.find((item) => item.id === input.nodeId)
    if (!node || node.type === 'terminal') return c.json({ error: 'Shareable card not found' }, 404)
    const result = store.addNodeReference(input.sourceCanvasId, input.nodeId, id, {
      x: input.x,
      y: input.y,
    })
    return c.json(store.canvasView(result.canvas), result.added ? 201 : 200)
  })
  .patch('/api/notes/:node', async (c) => {
    const { store, order } = c.var.app
    const nodeId = c.req.param('node'),
      mark = parseWriteMark(c.req.header('canvas-write')),
      resource = `note/${nodeId}`
    const { base, ...patch } = noteWriteSchema.parse(await c.req.json())
    if (store.noteHeld(nodeId)) return c.json({ error: 'Note is being edited by automation' }, 409)
    const note = store.note(nodeId)
    if (!note) return c.json({ error: 'Note not found' }, 404)
    const fresh = order.fresh(mark, resource, Object.keys(patch) as (keyof typeof patch)[])
    if (fresh.length) {
      if (fresh.includes('content') && patch.content !== undefined && base !== undefined)
        patch.content = reconcileText('note', base, patch.content, note.content)
      Object.assign(note, notePatchSchema.parse(pick(patch, fresh)))
      store.put('note', note)
      order.record(mark, resource, fresh)
    }
    return c.json(note)
  })
  .patch('/api/canvases/:id/layout', async (c) => {
    const { store, order } = c.var.app
    const id = c.req.param('id'),
      mark = parseWriteMark(c.req.header('canvas-write'))
    if (isSystemCanvas(id)) return c.json({ error: 'System canvases are read-only' }, 403)
    const { nodes } = layoutSchema.parse(await c.req.json())
    const cards = store.get<Canvas>('canvas', id)?.nodes ?? []
    // Every canvas showing a window shares its size, so that is ordered per window.
    const resource = (node: LayoutUpdate, field: LayoutField) => {
      const card = cards.find((item) => item.id === node.id)
      return card && isTerminalNode(card) && (field === 'width' || field === 'height')
        ? `window-size/${card.runtimeId}/${card.windowId}`
        : `layout/${id}/${node.id}`
    }
    const fresh = nodes.flatMap((node): LayoutUpdate[] => {
      const fields = writtenFields(node).filter(
        (field) => order.fresh(mark, resource(node, field), [field]).length,
      )
      if (!fields.length) return []
      return [
        {
          id: node.id,
          ...pick(node, fields),
          ...(node.expected && { expected: pick(node.expected, fields) }),
        },
      ]
    })
    try {
      const canvas =
        nodes.length && !fresh.length
          ? store.get<Canvas>('canvas', id)
          : store.applyLayout(id, fresh)
      if (!canvas) return c.json({ error: 'Canvas not found' }, 404)
      for (const node of fresh)
        for (const field of writtenFields(node)) order.record(mark, resource(node, field), [field])
      return c.json(store.canvasView(canvas))
    } catch (error) {
      if (error instanceof LayoutConflict)
        return c.json({ error: 'Layout changed on another device', code: 'layout-conflict' }, 409)
      throw error
    }
  })
  .delete('/api/canvases/:id/nodes/:node', (c) => {
    const { store } = c.var.app
    const id = c.req.param('id')
    if (isSystemCanvas(id)) return c.json({ error: 'System canvases are read-only' }, 403)
    const result = store.removeCard(id, c.req.param('node'), c.var.session)
    return result
      ? c.json({ ...result, canvas: store.canvasView(result.canvas) })
      : c.json({ error: 'Canvas not found' }, 404)
  })
  .post('/api/canvases/:id/removals/:token/undo', async (c) => {
    const { store } = c.var.app
    z.object({})
      .strict()
      .parse(await c.req.json())
    const canvas = store.restoreCard(c.req.param('id'), c.req.param('token'), c.var.session)
    return canvas
      ? c.json(store.canvasView(canvas))
      : c.json({ error: 'Undo expired or unavailable' }, 404)
  })
  .patch('/api/canvases/:id/background', async (c) => {
    const { store } = c.var.app
    const id = c.req.param('id')
    const canvas = store.get<Canvas>('canvas', id)
    if (!canvas) return c.json({ error: 'Canvas not found' }, 404)
    const { opacity } = backgroundOpacitySchema.parse(await c.req.json())
    if (!store.canvasView(canvas).background) return c.json({ error: 'Background not found' }, 404)
    store.setCanvasBackgroundOpacity(id, opacity)
    return c.json(store.canvasView(canvas))
  })
  .delete('/api/canvases/:id/background', (c) => {
    const { store } = c.var.app
    const id = c.req.param('id')
    const canvas = store.get<Canvas>('canvas', id)
    if (!canvas) return c.json({ error: 'Canvas not found' }, 404)
    store.removeCanvasBackground(id)
    return c.json(store.canvasView(canvas))
  })
  .get('/api/backgrounds/:id', async (c) => {
    const { store, options } = c.var.app
    const image = store.getBackground(c.req.param('id'))
    const body = image && (await options.assets?.readBlob(image.hash, image.size))
    if (!image || !body) return c.json({ error: 'Background not found' }, 404)
    const bytes = Buffer.concat(await body.toArray())
    c.header('Content-Type', storedBackgroundContentType(bytes))
    c.header('Content-Length', String(bytes.byteLength))
    c.header('Cross-Origin-Resource-Policy', 'same-origin')
    return c.body(bytes)
  })

// A background image is bytes, so it is not mounted with the JSON routes above.
export const canvasImageUploadApi = new Hono<AppEnv>().put(
  '/api/canvases/:id/background',
  requireSession,
  requireBackgroundImage,
  async (c) => {
    const { store, options } = c.var.app
    const id = c.req.param('id')
    if (!store.get<Canvas>('canvas', id)) return c.json({ error: 'Canvas not found' }, 404)
    const rawOpacity = c.req.query('opacity')
    const opacity =
      rawOpacity === undefined
        ? undefined
        : z.string().trim().min(1).transform(Number).pipe(opacitySchema).parse(rawOpacity)
    const image = await readBackground(c.req.raw)
    validateBackground(image, backgroundContentType(c.req.header('content-type')))
    // A canvas can be deleted while the upload is being read.
    if (!store.get<Canvas>('canvas', id) || !options.assets)
      return c.json({ error: 'Canvas not found' }, 404)
    const canvas = await options.assets.storeBytes(image, (hash) => {
      const current = store.get<Canvas>('canvas', id)
      if (!current) return
      store.setCanvasBackground(
        id,
        hash,
        opacity ?? store.canvasView(current).background?.opacity ?? DEFAULT_BACKGROUND_OPACITY,
      )
      return current
    })
    if (!canvas) return c.json({ error: 'Canvas not found' }, 404)
    return c.json(store.canvasView(canvas))
  },
)
