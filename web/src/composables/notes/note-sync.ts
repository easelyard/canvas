import { onScopeDispose, watch } from 'vue'
import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { sectionAt, sectionByIndex, withoutSection } from '../../../../shared/sections.ts'
import { noteOffset, serializeNote } from '../../utils/notes/note-document.ts'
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
  const caretSection = ({ state }: Editor, text: string) =>
    sectionAt(text, noteOffset(state.doc, state.selection.head)).index
  /**
   * The owner's text that the document was last made equal to. While a composition runs, the
   * owner's text may already hold a peer's edit that the document does not have.
   */
  let base = content()
  /** The composer's text before and after its section at `index` is sent. */
  let clearing: { index: number; before: string; after: string; text: string } | undefined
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
  /** Give the owner the document's text, or take the stored one when the document has none new. */
  function reconcile() {
    const current = editor()
    if (!current) return
    const stored = content()
    let local = textOf(current)
    let sent = clearing?.before === local && clearing.after === stored
    if (clearing && !sent && !current.view.composing) {
      // Text edited in another section kept the sent one in the document: remove it here too.
      const section = sectionByIndex(local, clearing.index)
      const was = sectionByIndex(base, clearing.index)
      if (section.text === clearing.text && was.text === clearing.text) {
        local = withoutSection(local, section)
        base = withoutSection(base, was)
        const tr = replaceNoteDocument(current.state, local).setMeta('preventUpdate', true)
        current.view.dispatch(closeHistory(tr).setMeta(sectionSent, true))
        clearing = undefined
        sent = true
      }
    }
    // A stored text replaces the DOM, which would break off an active composition. Only the
    // removal of a sent section may do that, when the word being composed is in it.
    if (current.view.composing && !(sent && caretSection(current, local) === clearing?.index))
      return
    if (current.isEditable && local !== base) return publish()
    clearing = undefined
    base = stored
    if (stored === local) return
    const tr = replaceNoteDocument(current.state, stored).setMeta('preventUpdate', true)
    if (sent) {
      current.view.dispatch(closeHistory(tr).setMeta(sectionSent, true))
      current.view.dispatch(closeHistory(current.state.tr))
      // The browser reports no end of a composition whose text was removed, and ProseMirror
      // would hold it open until the next key.
      if (current.view.composing) current.view.dom.dispatchEvent(new Event('compositionend'))
    } else current.view.dispatch(tr.setMeta('addToHistory', false))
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
      compositionTimer = setTimeout(reconcile, 30)
    },
    /**
     * The composer has sent this section, and its removal arrives like a peer's edit; only that
     * exact one belongs to this editor's undo history. Without a section, expect none.
     */
    expectClear(section?: ReturnType<typeof sectionAt>) {
      clearing = section && {
        index: section.index,
        before: content(),
        after: withoutSection(content(), section),
        text: section.text,
      }
    },
  }
}
