import { onScopeDispose } from 'vue'
import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Slice } from '@tiptap/pm/model'
import { splitRules } from '../../../../shared/sections.ts'
import { apiContext } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'
import { hasFileTransfer } from '../../utils/browser-file-input.ts'
import { clipboardHtml } from '../../utils/clipboard-formats.ts'
import { readClipboard } from '../../utils/clipboard-read.ts'
import {
  copiedNote,
  readNoteClipboard,
  reusedNoteClipboard,
  type NoteClipboard,
} from '../../utils/notes/note-clipboard.ts'
import {
  NOTE_LIMIT,
  noteDocument,
  noteLeaf,
  serializeNote,
} from '../../utils/notes/note-document.ts'
import { noteRange, type NoteRange } from '../../utils/notes/note-editing.ts'
import { captureRichPaste, type RichPaste } from '../../utils/terminal/rich-paste.ts'
import { beginCopyFeedback } from '../copy-feedback.ts'
import { notify } from '../notify.ts'
import { chooseRichPaste } from '../terminal/dialogs.ts'
import type { NoteFileProps, NoteFiles } from './note-files.ts'
import { pasteNoteAttachments, pasteRichNote } from './note-uploads.ts'

/** Copy, cut and paste in a note's editor: another note with its files, rich text, files or text. */
export function useNotePaste(
  editor: () => Editor | undefined,
  files: NoteFiles,
  props: Readonly<NoteFileProps>,
) {
  function copy(event: ClipboardEvent, cut = false) {
    const current = editor(),
      data = event.clipboardData
    if (!current || !data || current.state.selection.empty || (cut && !current.isEditable))
      return false
    event.preventDefault()
    const { from, to } = current.state.selection
    const content = current.state.doc.textBetween(from, to, '\n', noteLeaf)
    try {
      const { text, formats } = copiedNote(content, files.attachments.value, apiContext())
      data.setData('text/plain', text)
      if (formats) data.setData('text/html', clipboardHtml(text, formats))
      const removed = cut && current.commands.deleteSelection()
      beginCopyFeedback()(removed ? 'cut' : 'copied')
    } catch (error) {
      notify.error(error)
    }
    return true
  }

  /** How much text fits in place of this range. */
  const room = (current: Editor, { replaced }: NoteRange) =>
    NOTE_LIMIT - serializeNote(current.getJSON()).length + replaced.length

  function pasteNote(current: Editor, note: NoteClipboard) {
    if (!files.admit()) return
    const range = noteRange(current.state)
    const { base } = apiContext()
    const reused = reusedNoteClipboard(note, base, files.attachments.value)
    if (reused) files.insert({ ...reused, ...range })
    else if (pastedLength(note) > room(current, range)) notify.error(t('panels.note.tooLong'))
    else
      void pasteNoteAttachments(
        props.owner,
        range,
        note,
        files.attachments.value,
        props.insertAttachment,
      )
  }

  let choice: AbortController | undefined
  const closeChoice = () => choice?.abort()
  onScopeDispose(closeChoice)
  /** Let the reader choose how rich text comes in. */
  async function pasteRich(current: Editor, rich: RichPaste) {
    if (!files.admit()) return
    const range = files.hold(current)
    const releaseKeyboard = props.holdKeyboard?.()
    choice = new AbortController()
    const chosen = await chooseRichPaste(rich, choice.signal, room(current, range))
    files.release(range)
    if (chosen?.files.length) void pasteRichNote(props.owner, range, chosen, props.insertAttachment)
    else if (chosen) files.insert({ ...range, content: chosen.preview, attachments: [] })
    releaseKeyboard?.(true)
  }

  function pasteText(current: Editor, text: string) {
    const content = current.schema.nodeFromJSON(noteDocument(text)).content
    const tr = current.state.tr
      .replaceSelection(Slice.maxOpen(content))
      .scrollIntoView()
      .setMeta('paste', true)
      .setMeta('uiEvent', 'paste')
    current.view.dispatch(closeHistory(tr))
    current.view.dispatch(closeHistory(current.state.tr))
  }

  /** Whether the data held anything to paste. */
  function paste(data: DataTransfer | null) {
    const current = editor()
    if (!current || !data) return false
    const note = readNoteClipboard(data)
    if (note) pasteNote(current, note)
    else if (note === false) notify.error(t('fileTransfer.failed'))
    else {
      const text = data.getData('text/plain').replace(/\r\n?/g, '\n')
      const rich = captureRichPaste(data, true)
      if (rich) void pasteRich(current, rich)
      else if (hasFileTransfer(data)) files.addTransfer(noteRange(current.state), data)
      else if (splitRules(text) !== text)
        void pasteRich(current, { plain: [text], markdown: [text], attachments: [] })
      else if (text) pasteText(current, text)
      else return false
    }
    return true
  }
  async function pasteClipboard() {
    const current = editor()
    if (!current?.isEditable) return
    try {
      paste(await readClipboard(current.view.dom.ownerDocument.defaultView!.navigator.clipboard))
    } catch {
      notify.error(t('panels.note.pasteFailed'))
    }
  }

  return { copy, paste, pasteClipboard, closeChoice }
}

/** An attachment in stored text: a UUID between two markers. */
const tokenLength = 38
/** The length of a copied note once its files have ids here. */
const pastedLength = (note: NoteClipboard) =>
  note.parts.reduce(
    (length, part) => length + (typeof part === 'string' ? part.length : tokenLength),
    0,
  )
