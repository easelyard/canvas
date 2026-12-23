import { onScopeDispose } from 'vue'
import type { NoteInsertion, NoteOwner } from './note-uploads.ts'

/** Puts a finished upload into an editor; false while the editor has no document. */
type Insert = (value: NoteInsertion) => boolean

/** Every mounted editor, in mounting order. */
const editors: { key: string; insert: Insert }[] = []

/** The editor that takes this owner's uploads and maps their place through its edits. */
export const uploadTarget = ({ key }: NoteOwner) => editors.findLast((editor) => editor.key === key)

/**
 * Offer an editor to its owner's uploads while it is mounted, and tell whether it is their target.
 * One note can be open twice, on the Notes page and on the canvas below it: the last one mounted
 * is, and its edits reach the other as a peer's, so the place is mapped once.
 */
export function useUploadTarget(owner: NoteOwner, insert: Insert) {
  const editor = { key: owner.key, insert }
  editors.push(editor)
  onScopeDispose(() => editors.splice(editors.indexOf(editor), 1))
  return () => uploadTarget(owner) === editor
}
