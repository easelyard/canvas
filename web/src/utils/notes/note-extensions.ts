import { Extension } from '@tiptap/core'
import { dropCursor } from '@tiptap/pm/dropcursor'
import { Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { hasFileTransfer } from '../browser-file-input.ts'
import { NOTE_LIMIT, serializeNote } from './note-document.ts'
import { uploadPlaceholder } from './note-editing.ts'

// Tiptap's splitBlock can reject a selection ending at a paragraph boundary.
// Delete first so its native split command resolves the resulting caret.
export const NoteSelectionEnter = Extension.create({
  name: 'noteSelectionEnter',
  addKeyboardShortcuts() {
    return {
      Enter: () =>
        !this.editor.state.selection.empty &&
        this.editor.chain().deleteSelection().splitBlock().run(),
    }
  },
})

/** Refuse an edit that would make the note too long, and say so. */
export const noteSizeLimit = (refused: () => void) =>
  Extension.create({
    name: 'noteSizeLimit',
    addProseMirrorPlugins: () => [
      new Plugin({
        filterTransaction({ docChanged, doc }) {
          if (!docChanged || serializeNote(doc.toJSON()).length <= NOTE_LIMIT) return true
          queueMicrotask(refused)
          return false
        },
      }),
    ],
  })

/** Show where a dragged file would land, while the note takes files. */
export const fileDropCursor = (accepts: () => boolean) =>
  Extension.create({
    name: 'noteFileDropCursor',
    addProseMirrorPlugins: () => [
      dropCursor({ color: 'var(--ui-primary)', width: 2, class: 'note-file-dropcursor' }),
    ],
    extendNodeSchema: () => ({
      disableDropCursor: (_view: EditorView, _position: unknown, event: DragEvent) =>
        !accepts() || !hasFileTransfer(event.dataTransfer),
    }),
  })

/** Show the files of a pending upload at its place; an empty transaction redraws them. */
export const uploadPlaceholders = (
  pending: () => { offset: number; files: readonly string[] } | undefined,
  render: (files: readonly string[]) => HTMLElement,
  destroy: (element: Node) => void,
) =>
  Extension.create({
    name: 'noteUploadPlaceholders',
    // A plain plugin, not addDecorations: that builds in state.apply, before the place is mapped.
    addProseMirrorPlugins: () => [
      new Plugin({
        props: { decorations: ({ doc }) => uploadPlaceholder(doc, pending(), render, destroy) },
      }),
    ],
  })
