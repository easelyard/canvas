import { computed, shallowRef, watch } from 'vue'
import { useFileDialog } from '@vueuse/core'
import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import type { Transaction } from '@tiptap/pm/state'
import { blobUrl } from '../../../../shared/blob-url.ts'
import { apiContext } from '../../api/api.ts'
import type { Attachment } from '../../api/types.ts'
import { t } from '../../plugins/i18n.ts'
import { hasFileTransfer, readFileTransfer } from '../../utils/browser-file-input.ts'
import { noteOffset } from '../../utils/notes/note-document.ts'
import {
  mapNoteRange,
  noteRange,
  replaceNoteRange,
  type NoteRange,
} from '../../utils/notes/note-editing.ts'
import { presentDownload } from '../files/downloads.ts'
import { notify } from '../notify.ts'
import {
  noteUpload,
  uploadNoteAttachment,
  type NoteInsertion,
  type NoteOwner,
} from './note-uploads.ts'
import { useUploadTarget } from './upload-target.ts'

/** The note an editor shows, which stays the same while it is mounted. */
export interface NoteFileProps {
  owner: NoteOwner
  attachments: Attachment[]
  /** Puts a finished upload into the stored note when no editor takes it. */
  insertAttachment: (value: NoteInsertion) => void
  /** Keeps a mobile keyboard open until the returned function is called. */
  holdKeyboard?: () => ((returned: boolean) => void) | undefined
}

/** The files of one editor's note: from the picker or a drop, through one upload, to a chip. */
export function useNoteFiles(editor: () => Editor | undefined, props: Readonly<NoteFileProps>) {
  const inserted = shallowRef<Attachment[]>([])
  /** The note's files, with those inserted since its last snapshot. */
  const attachments = computed(() => [
    ...props.attachments,
    ...inserted.value.filter(({ id }) => !props.attachments.some((item) => item.id === id)),
  ])

  const upload = computed(() => noteUpload(props.owner))
  // Placeholders are decorations; an empty transaction redraws them.
  watch(upload, () => {
    const current = editor()
    if (current) current.view.dispatch(current.state.tr)
  })
  function insert(value: NoteInsertion) {
    const current = editor()
    // A read-only editor publishes nothing, so the stored note takes the files itself.
    if (!current?.isEditable) return false
    inserted.value = [...inserted.value, ...value.attachments]
    current.view.dispatch(closeHistory(replaceNoteRange(current.state, value)))
    current.view.dispatch(closeHistory(current.state.tr))
    return true
  }
  const isUploadTarget = useUploadTarget(props.owner, insert)

  /** Whether the note takes files now: it holds one upload at a time. */
  const accepts = () => !!editor()?.isEditable && !upload.value
  /** As `accepts`, and an upload in progress is named as the reason. */
  function admit() {
    if (upload.value) notify.error(t('panels.file.uploadBusy'))
    return accepts()
  }
  const start = (range: NoteRange, file: File) =>
    void uploadNoteAttachment(props.owner, range, file, props.insertAttachment)
  /** Upload the pasted or dropped file. */
  function addTransfer(range: NoteRange, data: DataTransfer) {
    if (!admit()) return
    const { files, error } = readFileTransfer(data)
    if (error === 'folders') notify.error(t('terminal.upload.foldersUnsupported'))
    else if (error) notify.error(t('panels.file.unreadableTransfer'))
    else if (files.length !== 1) notify.error(t('panels.file.singleOnly'))
    else start(range, files[0]!)
  }

  /** Places in the text that wait for the reader: a file to choose, or the form of a paste. */
  const held = new Set<NoteRange>()
  /** The selection, which keeps to its text through later edits until it is released. */
  function hold(current: Editor) {
    const range = noteRange(current.state)
    held.add(range)
    return range
  }
  const release = (range: NoteRange) => held.delete(range)

  const picker = useFileDialog({ multiple: false, reset: true })
  /** What waits for the native picker. */
  let choice:
    | { range: NoteRange; signal: AbortSignal; releaseKeyboard?: (returned: boolean) => void }
    | undefined
  function choose() {
    const current = editor()
    if (!current?.isEditable) return
    choice = {
      range: hold(current),
      signal: apiContext().signal,
      releaseKeyboard: props.holdKeyboard?.(),
    }
    picker.open()
  }
  function endChoice() {
    const ended = choice
    choice = undefined
    if (!ended) return
    release(ended.range)
    ended.releaseKeyboard?.(true)
    return ended
  }
  picker.onChange((files) => {
    // `open()` resets a previous selection with a null change before the picker shows.
    if (!files) return
    const ended = endChoice(),
      file = files[0]
    if (ended && file && !ended.signal.aborted && admit()) start(ended.range, file)
  })
  picker.onCancel(endChoice)

  return {
    attachments,
    /** The note's one upload, whichever editor started it. */
    upload,
    accepts,
    admit,
    insert,
    addTransfer,
    hold,
    release,
    choose,
    /** Keep pending places on their text through an edit, before the view draws it. */
    map(transaction: Transaction) {
      if (upload.value && isUploadTarget()) mapNoteRange(upload.value, transaction)
      for (const range of held) mapNoteRange(range, transaction)
    },
    dragOver(event: DragEvent) {
      if (!hasFileTransfer(event.dataTransfer)) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer!.dropEffect = accepts() ? 'copy' : 'none'
    },
    drop(event: DragEvent) {
      const current = editor(),
        data = event.dataTransfer
      if (!current || !data || !hasFileTransfer(data)) return false
      event.stopPropagation()
      const place = current.view.posAtCoords({ left: event.clientX, top: event.clientY })
      if (!place) return false
      const offset = noteOffset(current.state.doc, place.pos)
      addTransfer({ offset, end: offset, replaced: '' }, data)
      return true
    },
    /** Open an attachment in the preview dialog; false when the note does not have it. */
    preview(id: string) {
      const attachment = attachments.value.find((item) => item.id === id)
      if (attachment)
        void presentDownload({ ...attachment, url: blobUrl(attachment) }).catch(notify.error)
      return !!attachment
    },
  }
}
export type NoteFiles = ReturnType<typeof useNoteFiles>
