import type { EditorEvents } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'

/** Marks the edit that removes a section the composer has sent. */
export const sectionSent = 'noteSectionSent'

/**
 * Fade between the documents when a section is sent, or when undo adds or removes one. The editor
 * commits at once and only a noninteractive snapshot fades out, so undo and further typing always
 * see the committed document.
 */
export function animateSection({ editor, transaction: tr }: EditorEvents['beforeTransaction']) {
  const sectionsChanged =
    tr.before.childCount !== tr.doc.childCount || !tr.before.textContent || !tr.doc.textContent
  if (!tr.getMeta(sectionSent) && !(isHistoryTransaction(tr) && sectionsChanged)) return
  const source = editor.view.dom
  const growing = tr.doc.content.size > tr.before.content.size
  const ghost = source.cloneNode(true) as HTMLElement
  ghost.inert = true
  ghost.removeAttribute('role')
  ghost.removeAttribute('contenteditable')
  ghost.classList.add('note-fading')
  source.after(ghost)
  ghost.scrollTop = source.scrollTop
  ghost.animate(
    [
      { opacity: 1 },
      { opacity: 0, transform: growing ? 'translateY(0.25rem)' : 'translateY(-0.25rem)' },
    ],
    { duration: 140, easing: 'ease-out' },
  ).onfinish = () => ghost.remove()
  source.animate(
    [
      { opacity: 0, transform: growing ? 'translateY(-0.25rem)' : 'translateY(0.25rem)' },
      { opacity: 1 },
    ],
    { duration: 160, easing: 'ease-out' },
  )
}
