// Canvases, their cards, notes, layout and backgrounds.
import { isSystemCanvas } from '../../shared/system-canvases.ts'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { requireBackgroundImage, requireSession } from './access.ts'
import { randomBytes } from 'node:crypto'
import { newId } from '../../shared/ids.ts'
import { z } from 'zod'
import {
  canvasSchema,
  defaultNoteLayout,
  isTerminalNode,
  nodeLayoutSchema,
  type Canvas,
} from '../model.ts'
import type { Store } from '../state.ts'
import { parseWriteMark } from '../write-order.ts'
import { type LayoutField, type LayoutUpdate } from '../../shared/layout.ts'
import {
  DEFAULT_BACKGROUND_OPACITY,
  backgroundContentType,
  validateBackground,
  readBackground,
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
  return nodes.every((node) => !isTerminalNode(node) || !!store.directory.find(node.id))
}

const requireCanvas = (store: Store, id: string) => {
  const canvas = store.canvases.get(id)
  if (!canvas) throw new HTTPException(404, { message: 'Canvas not found' })
  return canvas
}
const refuseSystemCanvas = (id: string) => {
  if (isSystemCanvas(id)) throw new HTTPException(403, { message: 'System canvases are read-only' })
}
const editableCanvas = (store: Store, id: string) => {
  refuseSystemCanvas(id)
  return requireCanvas(store, id)
}

const standaloneNoteSchema = noteCreateSchema.pick({ title: true, content: true, color: true })

const noteWriteSchema = notePatchSchema
  .extend({ base: z.string().max(200_000).optional() })
  .refine((value) => (value.content === undefined) === (value.base === undefined))

export const canvasesApi = new Hono<AppEnv>()
  .post('/api/notes', async (c) => {
    const value = standaloneNoteSchema.parse(await c.req.json())
    const note = c.var.app.store.canvases.saveNote(value)
    return c.json({ ...defaultNoteLayout, ...note }, 201)
  })
  .delete('/api/notes/:node', (c) => {
    const { store } = c.var.app,
      id = c.req.param('node')
    if (!store.canvases.note(id)) return c.json({ error: 'Note not found' }, 404)
    if (store.automation.noteHeld(id))
      return c.json({ error: 'Note is being edited by automation' }, 409)
    store.canvases.removeNote(id)
    return c.json({ ok: true })
  })
  .post('/api/canvases', async (c) => {
    const { store } = c.var.app
    const value = canvasSchema.parse(await c.req.json())
    if (value.id) return c.json({ error: 'ID is assigned by the server' }, 400)
    if (!validReferences(store, value.nodes)) return c.json({ error: 'Terminal changed' }, 409)
    return c.json(store.canvases.view(store.canvases.save(value)), 201)
  })
  .patch('/api/canvases/:id', async (c) => {
    const { store } = c.var.app
    const patch = canvasPatchSchema.parse(await c.req.json())
    const canvas = editableCanvas(store, c.req.param('id'))
    return c.json(store.canvases.view(store.canvases.save({ ...canvas, ...patch })))
  })
  .delete('/api/canvases/:id', (c) => {
    const { store } = c.var.app
    const id = c.req.param('id')
    refuseSystemCanvas(id)
    store.canvases.remove(id)
    return c.json({ ok: true })
  })
  .post('/api/canvases/:id/nodes', async (c) => {
    const { store } = c.var.app
    const { nodes } = nodeListSchema.parse(await c.req.json())
    const canvas = editableCanvas(store, c.req.param('id'))
    if (!validReferences(store, nodes)) return c.json({ error: 'Terminal changed' }, 409)
    for (const node of nodes)
      if (!canvas.nodes.some((existing) => existing.id === node.id)) canvas.nodes.push(node)
    return c.json(store.canvases.view(store.canvases.save(canvasSchema.parse(canvas))))
  })
  .post('/api/canvases/:id/notes', async (c) => {
    const { store } = c.var.app
    const value = noteCreateSchema.parse(await c.req.json())
    const canvas = editableCanvas(store, c.req.param('id'))
    const note = {
      id: newId('note', randomBytes(12)),
      type: 'note' as const,
      ...value,
    }
    return c.json(store.canvases.view(store.canvases.createNoteCard(canvas, note)), 201)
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
    editableCanvas(store, id)
    const node = editableCanvas(store, input.sourceCanvasId).nodes.find(
      (item) => item.id === input.nodeId,
    )
    if (!node || node.type === 'terminal') return c.json({ error: 'Shareable card not found' }, 404)
    const result = store.canvases.addReference(input.sourceCanvasId, input.nodeId, id, {
      x: input.x,
      y: input.y,
    })
    return c.json(store.canvases.view(result.canvas), result.added ? 201 : 200)
  })
  .patch('/api/notes/:node', async (c) => {
    const { store, order } = c.var.app
    const nodeId = c.req.param('node'),
      mark = parseWriteMark(c.req.header('canvas-write')),
      subject = `note/${nodeId}`
    const { base, ...patch } = noteWriteSchema.parse(await c.req.json())
    if (store.automation.noteHeld(nodeId))
      return c.json({ error: 'Note is being edited by automation' }, 409)
    const note = store.canvases.note(nodeId)
    if (!note) return c.json({ error: 'Note not found' }, 404)
    const fresh = order.fresh(mark, subject, Object.keys(patch) as (keyof typeof patch)[])
    if (fresh.length) {
      const { content } = patch
      const text =
        fresh.includes('content') && content !== undefined && base !== undefined
          ? { base, content }
          : undefined
      if (text) patch.content = order.merge(mark, subject, 'note', text, note.content)
      Object.assign(note, notePatchSchema.parse(pick(patch, fresh)))
      store.canvases.saveNote(note)
      order.record(mark, subject, fresh, text)
    }
    return c.json(store.answer(note))
  })
  .patch('/api/canvases/:id/layout', async (c) => {
    const { store, order } = c.var.app
    const id = c.req.param('id'),
      mark = parseWriteMark(c.req.header('canvas-write'))
    const { nodes } = layoutSchema.parse(await c.req.json())
    let canvas = editableCanvas(store, id)
    // Every canvas showing a window shares its size, so that is ordered per window.
    const subject = (node: LayoutUpdate, field: LayoutField) => {
      const card = canvas.nodes.find((item) => item.id === node.id)
      return card && isTerminalNode(card) && (field === 'width' || field === 'height')
        ? `window-size/${card.id}`
        : `layout/${id}/${node.id}`
    }
    const fresh = nodes.flatMap((node): LayoutUpdate[] => {
      const card = canvas.nodes.find((item) => item.id === node.id)
      // A taken-over terminal keeps the size automation set; the answer returns it to the page.
      const held =
        card && isTerminalNode(card) && store.automation.takeover({ terminalId: card.id })
      const fields = writtenFields(node).filter(
        (field) =>
          !(held && (field === 'width' || field === 'height')) &&
          order.fresh(mark, subject(node, field), [field]).length,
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
    if (fresh.length) canvas = store.canvases.applyLayout(id, fresh)
    for (const node of fresh)
      for (const field of writtenFields(node)) order.record(mark, subject(node, field), [field])
    return c.json(store.answer(store.canvases.view(canvas)))
  })
  .delete('/api/canvases/:id/nodes/:node', (c) => {
    const { store } = c.var.app
    const id = c.req.param('id')
    refuseSystemCanvas(id)
    const result = store.canvases.removeCard(id, c.req.param('node'), c.var.session)
    return result
      ? c.json({ ...result, canvas: store.canvases.view(result.canvas) })
      : c.json({ error: 'Canvas not found' }, 404)
  })
  .post('/api/canvases/:id/removals/:token/undo', async (c) => {
    const { store } = c.var.app
    z.object({})
      .strict()
      .parse(await c.req.json())
    const canvas = store.canvases.restoreCard(
      c.req.param('id'),
      c.req.param('token'),
      c.var.session,
    )
    return canvas
      ? c.json(store.canvases.view(canvas))
      : c.json({ error: 'Undo expired or unavailable' }, 404)
  })
  .patch('/api/canvases/:id/background', async (c) => {
    const { store } = c.var.app
    const id = c.req.param('id')
    const canvas = requireCanvas(store, id)
    const { opacity } = backgroundOpacitySchema.parse(await c.req.json())
    if (!store.canvases.view(canvas).background)
      return c.json({ error: 'Background not found' }, 404)
    store.contents.setCanvasBackgroundOpacity(id, opacity)
    return c.json(store.canvases.view(canvas))
  })
  .delete('/api/canvases/:id/background', (c) => {
    const { store } = c.var.app
    const id = c.req.param('id')
    const canvas = requireCanvas(store, id)
    store.contents.removeCanvasBackground(id)
    return c.json(store.canvases.view(canvas))
  })

// A background image is bytes, so it is not mounted with the JSON routes above.
export const canvasImageUploadApi = new Hono<AppEnv>().put(
  '/api/canvases/:id/background',
  requireSession,
  requireBackgroundImage,
  async (c) => {
    const { store, assets } = c.var.app
    const id = c.req.param('id')
    requireCanvas(store, id)
    const rawOpacity = c.req.query('opacity')
    const opacity =
      rawOpacity === undefined
        ? undefined
        : z.string().trim().min(1).transform(Number).pipe(opacitySchema).parse(rawOpacity)
    const image = await readBackground(c.req.raw)
    validateBackground(image, backgroundContentType(c.req.header('content-type')))
    const canvas = await assets.storeBytes(image, (hash) => {
      // The canvas may have been deleted while its image was read.
      const current = requireCanvas(store, id)
      store.contents.setCanvasBackground(
        id,
        hash,
        opacity ?? store.canvases.view(current).background?.opacity ?? DEFAULT_BACKGROUND_OPACITY,
      )
      return current
    })
    return c.json(store.canvases.view(canvas))
  },
)
