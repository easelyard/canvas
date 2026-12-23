import { watch } from 'vue'
import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { withoutSection, type sectionAt } from '../../../../shared/sections.ts'
import { serializeNote } from '../../utils/notes/note-document.ts'
import { replaceNoteDocument } from '../../utils/notes/note-editing.ts'
import { sectionSent } from '../../utils/notes/section-motion.ts'

/**
 * Keep an editor's document and its owner's stored text in step. The editor owns its document:
 * binding the text both ways would replace the DOM under an active IME composition.
 */
export function useNoteSync(
  editor: () => Editor | undefined,
  content: () => string,
  change: (content: string) => void,
) {
  const textOf = (current: Editor) => serializeNote(current.getJSON())
  /** Recent texts of this editor: a late copy of one is an echo, not a peer's edit. */
  const produced: string[] = []
  /** The last text both sides agreed on. */
  let synced = content()
  /** The composer's text before and after its section is sent. */
  let clearing: { before: string; after: string } | undefined

  function changed() {
    const current = editor()
    // A composition is one edit: neither save nor publish its intermediate preedit.
    if (!current?.isEditable || current.view.composing) return
    const text = textOf(current)
    if (text === content()) return
    produced.push(text)
    if (produced.length > 32) produced.shift()
    synced = text
    change(text)
  }
  function takeStored() {
    const current = editor()
    // Applying a peer's edit replaces the DOM; never do so under an active composition.
    if (!current || current.view.composing) return
    const stored = content(),
      local = textOf(current)
    const sent = clearing?.before === local && clearing.after === stored
    clearing = undefined
    if (stored === local) {
      produced.length = 0
      synced = stored
      return
    }
    if (!sent && produced.includes(stored)) return
    synced = stored
    const tr = replaceNoteDocument(current.state, stored).setMeta('preventUpdate', true)
    if (sent) {
      current.view.dispatch(closeHistory(tr).setMeta(sectionSent, true))
      current.view.dispatch(closeHistory(current.state.tr))
    } else current.view.dispatch(tr.setMeta('addToHistory', false))
  }
  watch(content, takeStored)

  return {
    /** The document changed: publish it. */
    changed,
    /**
     * ProseMirror ends a composition shortly after the event. One that changed nothing yields to
     * a peer's edit received meanwhile.
     */
    compositionEnded() {
      setTimeout(() => {
        const current = editor()
        if (!current || current.view.composing) return
        if (textOf(current) === synced) takeStored()
        else changed()
      }, 30)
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
