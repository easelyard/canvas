import type { NoteNode } from './model.ts'
import type { Store } from './state.ts'

/** A library note and the reference to place on a fixture's canvas. */
export function createTestNote(store: Store, options: Partial<NoteNode> = {}) {
  const { x = 0, y = 0, width = 320, height = 240, ...note } = options
  const { id } = store.canvases.saveNote(note)
  return { id, type: 'note' as const, x, y, width, height }
}
