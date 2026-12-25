import { onScopeDispose, watch } from 'vue'
import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { withoutSection, type sectionAt } from '../../../../shared/sections.ts'
import { serializeNote } from '../../utils/notes/note-document.ts'
import { replaceNoteDocument } from '../../utils/notes/note-editing.ts'
import { sectionSent } from '../../utils/notes/section-motion.ts'

/** ProseMirror gives up a composition Android leaves open after five seconds without an event. */
const COMPOSITION_TIMEOUT_MS = 5100

/**
 * Keep an editor's document and its owner's text in step. The editor owns its document: binding
 * the text both ways would replace the DOM under an active IME composition.
 */
export function useNoteSync(
  editor: () => Editor | undefined,
  content: () => string,
  change: (content: string, base: string) => void,
) {
  const textOf = (current: Editor) => serializeNote(current.getJSON())
  /**
   * The owner's text that the document was last made equal to. While a composition runs, the
   * owner's text may already hold a peer's edit that the document does not have.
   */
  let base = content()
  /** The composer's text before and after its section is sent. */
  let clearing: { before: string; after: string } | undefined
  let compositionTimer: ReturnType<typeof setTimeout> | undefined
  onScopeDispose(() => clearTimeout(compositionTimer))

  /** Give the owner the document's text, with the text it was made from. */
  function publish() {
    const current = editor()
    if (!current?.isEditable) return
    const text = textOf(current)
    if (text !== base && text !== content()) change(text, base)
    base = text
  }
  function takeStored() {
    const current = editor()
    // Applying a peer's edit replaces the DOM; never do so under an active composition.
    if (!current || current.view.composing) return
    const stored = content(),
      local = textOf(current)
    const sent = clearing?.before === local && clearing.after === stored
    clearing = undefined
    base = stored
    if (stored === local) return
    const tr = replaceNoteDocument(current.state, stored).setMeta('preventUpdate', true)
    if (sent) {
      current.view.dispatch(closeHistory(tr).setMeta(sectionSent, true))
      current.view.dispatch(closeHistory(current.state.tr))
    } else current.view.dispatch(tr.setMeta('addToHistory', false))
  }
  /** Give the owner the document's text, or take the stored one when the document has none new. */
  function reconcile() {
    const current = editor()
    if (!current || current.view.composing) return
    if (current.isEditable && textOf(current) !== base) publish()
    else takeStored()
  }
  watch(content, reconcile)

  return {
    publish,
    /** The document changed. A composition is one edit, so its intermediate text stays here. */
    changed() {
      if (!editor()?.view.composing) publish()
    },
    /** A composition is under way; one Android leaves open ends without an event. */
    composing() {
      clearTimeout(compositionTimer)
      compositionTimer = setTimeout(reconcile, COMPOSITION_TIMEOUT_MS)
    },
    /** ProseMirror ends a composition shortly after the event. */
    compositionEnded() {
      clearTimeout(compositionTimer)
      setTimeout(reconcile, 30)
    },
    /**
     * The composer has sent this section, and its removal arrives like a peer's edit; only that
     * exact one belongs to this editor's undo history. Without a section, expect none.
     */
    expectClear(section?: ReturnType<typeof sectionAt>) {
      clearing = section && { before: content(), after: withoutSection(content(), section) }
    },
  }
}
