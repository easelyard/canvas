import type { Canvas, NotePatch, NoteCanvasNode } from '../../api/types.ts'
import type { TextEdit } from '../../composables/notes/text-saves.ts'
import type { LayoutPatch } from './layout-saves.ts'

export interface PendingEdits {
  layouts: [string, [string, LayoutPatch][]][]
  notes: [string, TextEdit][]
  /** The drafts of terminals' composers, by terminal. */
  composers: [string, TextEdit][]
}
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>

const NOTE_COLOURS = ['yellow', 'blue', 'green', 'pink', 'neutral']

function layoutPatch(entry: LayoutPatch): LayoutPatch {
  return Object.fromEntries(
    ['x', 'y', 'width', 'height'].flatMap((key) => {
      const number = entry[key as keyof LayoutPatch]
      return typeof number === 'number' && Number.isFinite(number) ? [[key, number]] : []
    }),
  )
}

function readLayouts(value: PendingEdits, canvases: Canvas[], result: PendingEdits) {
  for (const [canvasId, entries] of value.layouts || []) {
    const canvas = canvases.find((canvas) => canvas.id === canvasId)
    if (!canvas) continue
    const nodes: [string, LayoutPatch][] = []
    for (const [id, entry] of entries) {
      if (!canvas.nodes.some((node) => node.id === id)) continue
      const patch = layoutPatch(entry)
      if (Object.keys(patch).length) nodes.push([id, patch])
    }
    if (nodes.length) result.layouts.push([canvasId, nodes])
  }
}

function notePatch(edit: TextEdit): NotePatch | undefined {
  const patch: NotePatch = {}
  if (typeof edit.patch.title === 'string') patch.title = edit.patch.title
  if (typeof edit.patch.content === 'string') patch.content = edit.patch.content
  if (NOTE_COLOURS.includes(edit.patch.color || '')) patch.color = edit.patch.color
  return Object.keys(patch).length ? patch : undefined
}

function noteExists(id: string, canvases: Canvas[], unplaced: Pick<NoteCanvasNode, 'id'>[]) {
  return (
    unplaced.some((note) => note.id === id) ||
    canvases.some((canvas) => canvas.nodes.some((node) => node.type === 'note' && node.id === id))
  )
}

function readNotes(
  value: PendingEdits,
  canvases: Canvas[],
  unplaced: Pick<NoteCanvasNode, 'id'>[],
  result: PendingEdits,
) {
  for (const [id, edit] of value.notes || []) {
    const patch = notePatch(edit)
    if (!patch || !noteExists(id, canvases, unplaced)) continue
    result.notes.push([id, { patch, ...(typeof edit.base === 'string' && { base: edit.base }) }])
  }
}

function readComposers(value: PendingEdits, result: PendingEdits) {
  for (const [id, { patch, base }] of value.composers || [])
    if (typeof patch.content === 'string')
      result.composers.push([
        id,
        { patch: { content: patch.content }, ...(typeof base === 'string' && { base }) },
      ])
}

/** Drafts belong to the endpoint, even if another tab changes its local entry. */
export function createPendingEdits(storage?: Storage) {
  const memory = new Map<string, string>()
  const key = (base: string) => `canvas:pending-edits:${encodeURIComponent(base)}`
  function save(
    base: string,
    layouts: Map<string, Map<string, LayoutPatch>>,
    notes: Map<string, TextEdit>,
    composers: Map<string, TextEdit>,
  ) {
    if (!base) return
    const value: PendingEdits = {
      layouts: [...layouts]
        .filter(([, nodes]) => nodes.size)
        .map(([id, nodes]) => [id, [...nodes]]),
      notes: [...notes],
      composers: [...composers],
    }
    const serialized = Object.values(value).some((edits) => edits.length)
      ? JSON.stringify(value)
      : ''
    if (serialized) memory.set(base, serialized)
    else memory.delete(base)
    try {
      if (serialized) storage?.setItem(key(base), serialized)
      else storage?.removeItem(key(base))
    } catch {
      /* Keep the current-page copy if session storage is unavailable. */
    }
  }
  function read(
    base: string,
    canvases: Canvas[],
    unplaced: Pick<NoteCanvasNode, 'id'>[] = [],
  ): PendingEdits {
    const result: PendingEdits = { layouts: [], notes: [], composers: [] }
    try {
      const raw = memory.get(base) ?? storage?.getItem(key(base))
      if (!raw) return result
      const value: PendingEdits = JSON.parse(raw)
      readLayouts(value, canvases, result)
      readNotes(value, canvases, unplaced, result)
      readComposers(value, result)
      return result
    } catch {
      return { layouts: [], notes: [], composers: [] }
    }
  }
  return { save, read }
}
