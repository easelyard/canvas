import { sectionAt } from '../../../../shared/sections.ts'
import { apiContext } from '../../api/api.ts'
import type { Attachment } from '../../api/types.ts'
import { copiedNote } from '../../utils/notes/note-clipboard.ts'
import { copyText } from '../clipboard.ts'
import { notify } from '../notify.ts'

/** Copy a whole note, or its section at `offset`. */
export function copyNote(
  content: string,
  attachments: Attachment[],
  offset?: number,
  document: Document = globalThis.document,
) {
  const value = offset === undefined ? content : sectionAt(content, offset).text
  if (!value) return
  try {
    const { text, formats } = copiedNote(value, attachments, apiContext())
    void copyText(text, formats, { document })
  } catch (error) {
    notify.error(error)
  }
}
