import { copyText } from '../../utils/clipboard.ts'
import {
  clipboardText,
  noteClipboard,
  NOTE_CLIPBOARD_TYPE,
} from '../../utils/notes/note-clipboard.ts'
import { apiContext } from '../../api/api.ts'
import { reportDownloadError } from '../files/downloads.ts'
import type { Attachment } from '../../api/types.ts'
import { divider, sectionAt } from '../../../../shared/sections.ts'

export function copyNote(content: string, attachments: Attachment[] = [], offset?: number) {
  const value = offset === undefined ? content : sectionAt(content, offset).text
  if (!value) return
  try {
    const note = noteClipboard(value, attachments, apiContext())
    const formats =
      value.includes(divider) || note.parts.some((part) => typeof part !== 'string')
        ? { [NOTE_CLIPBOARD_TYPE]: JSON.stringify(note) }
        : undefined
    void copyText(clipboardText(note), formats)
  } catch (error) {
    reportDownloadError(error)
  }
}
