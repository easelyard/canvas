import { randomUUID } from 'node:crypto'
import type { NoteNode, Store } from './state.ts'

/** A library note and the reference to place on a fixture's canvas. */
export function createTestNote(store: Store, options: Partial<NoteNode> = {}) {
  const {
    id = randomUUID(),
    x = 0,
    y = 0,
    width = 320,
    height = 240,
    title,
    content,
    color,
  } = options
  store.put('note', { id, title, content, color })
  return { id, type: 'note' as const, x, y, width, height }
}
