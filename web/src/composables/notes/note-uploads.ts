import { shallowReactive, watch } from 'vue'
import {
  api,
  apiContext,
  apiRevision,
  apiUpload,
  requireCurrentApi,
  segment,
} from '../../api/api.ts'
import { loadCanvasFile } from '../files/file-transfer.ts'
import type { NoteRange } from '../../utils/notes/note-editing.ts'
import type { CanvasFileReference } from '../../utils/files/file-reference.ts'
import { loadNoteClipboard, type NoteClipboard } from '../../utils/notes/note-clipboard.ts'
import { notify } from '../notify.ts'
import { pendingWrites } from '../pending-writes.ts'
import { uploadTarget } from './upload-target.ts'
import { attachmentToken } from '../../../../shared/attachment.ts'
import { splitRules } from '../../../../shared/sections.ts'
import type { PastePart } from '../../../../shared/paste.ts'
import type { Attachment } from '../../api/types.ts'

export interface NoteInsertion extends NoteRange {
  content: string
  attachments: Attachment[]
}
/** The server resource owning a note's files: a canvas note or a terminal composer. */
export interface NoteOwner {
  key: string
  path: string
}
export const noteOwner = (noteId: string): NoteOwner => ({
  key: noteId,
  path: `/api/notes/${segment(noteId)}`,
})
export interface NoteUpload extends NoteRange {
  controller: AbortController
  uploading: boolean
  name: string
  fileCount: number
  /** Filenames the insertion adds, in document order, shown as placeholders while uploading. */
  files: string[]
  transferred: number
  total?: number
}
const pending = shallowReactive(new Map<string, NoteUpload>())
export function noteUpload(owner: NoteOwner) {
  return pending.get(owner.key)
}
watch(apiRevision, () => {
  for (const upload of pending.values()) upload.controller.abort()
  pending.clear()
})

/** Puts a finished upload into the stored note when no editor takes it. */
type Store = (value: NoteInsertion) => void

/** Uploads belong to the note, so changing its canvas representation does not cancel them. */
async function upload(
  owner: NoteOwner,
  range: NoteRange,
  filenames: string[],
  prepare: (
    signal: AbortSignal,
  ) => Promise<{ files: (File | Attachment)[]; parts: PastePart[]; split?: boolean }>,
  store: Store,
  uploading = true,
) {
  if (pending.has(owner.key)) return
  const context = apiContext(),
    task = shallowReactive<NoteUpload>({
      ...range,
      controller: new AbortController(),
      uploading,
      name: '',
      fileCount: 0,
      files: filenames,
      transferred: 0,
    })
  pending.set(owner.key, task)
  pendingWrites.start(owner.key, 'upload')
  try {
    const signal = AbortSignal.any([context.signal, task.controller.signal])
    const { files, parts, split } = await prepare(signal),
      attachments: Attachment[] = []
    // A file pasted into a picture-in-picture window belongs to that window's realm.
    const incoming = files.filter((file): file is File => !('id' in file))
    task.name = incoming.length === 1 ? incoming[0]!.name : ''
    task.fileCount = incoming.length
    task.total = incoming.reduce((total, file) => total + file.size, 0)
    let transferred = 0
    for (const file of files) {
      requireCurrentApi(context)
      signal.throwIfAborted()
      if ('id' in file) {
        attachments.push(file)
        continue
      }
      const query = new URLSearchParams({ filename: file.name, size: String(file.size) })
      attachments.push(
        await apiUpload<Attachment>(
          `${owner.path}/files?${query}`,
          file,
          (loaded) => {
            task.transferred = transferred + loaded
          },
          signal,
          context,
        ),
      )
      transferred += file.size
      task.transferred = transferred
    }
    requireCurrentApi(context)
    signal.throwIfAborted()
    if (pending.get(owner.key) !== task) return
    const content = parts
      .map((part) =>
        typeof part === 'string' ? part : attachmentToken(attachments[part.file]!.id),
      )
      .join('')
    const value: NoteInsertion = {
      content: split ? splitRules(content) : content,
      attachments,
      offset: task.offset,
      end: task.end,
      replaced: task.replaced,
    }
    // Settle before inserting, so the inserting transaction already drops the placeholders.
    pending.delete(owner.key)
    pendingWrites.stop(owner.key, 'upload')
    if (!uploadTarget(owner)?.insert(value)) store(value)
  } catch (error) {
    if (!task.controller.signal.aborted && !context.signal.aborted) notify.error(error)
  } finally {
    if (pending.get(owner.key) === task) {
      pending.delete(owner.key)
      pendingWrites.stop(owner.key, 'upload')
    }
  }
}
export function pasteRichNote(
  owner: NoteOwner,
  range: NoteRange,
  value: { files: File[]; parts: PastePart[]; split?: boolean },
  store: Store,
) {
  return upload(
    owner,
    range,
    value.files.map((file) => file.name),
    async () => value,
    store,
  )
}
export function uploadNoteAttachment(owner: NoteOwner, range: NoteRange, file: File, store: Store) {
  return upload(
    owner,
    range,
    [file.name],
    async () => ({ files: [file], parts: [{ file: 0, format: 'path' }] }),
    store,
  )
}
export function pasteNoteAttachments(
  owner: NoteOwner,
  range: NoteRange,
  note: NoteClipboard,
  attachments: readonly Attachment[],
  store: Store,
) {
  const context = apiContext()
  const files = note.parts.filter((part) => typeof part !== 'string')
  const owned = new Map(attachments.map((attachment) => [attachment.id, attachment]))
  const ownedFile = ({ attachmentId }: CanvasFileReference) => owned.get(attachmentId ?? '')
  const key = ({ hash, filename }: CanvasFileReference) => `${hash}/${filename}`
  const local = files
    .map(({ reference }) => reference)
    .filter((reference) => reference.base === context.base)
  // This instance stores the content already: attach it by hash, without copying bytes.
  const linking = new Map(
    local
      .filter((reference) => !ownedFile(reference))
      .map((reference) => [key(reference), { hash: reference.hash, filename: reference.filename }]),
  )
  return upload(
    owner,
    range,
    files.map(({ filename }) => filename),
    async (signal) => {
      const linked = new Map<string, Attachment>()
      if (linking.size) {
        const created = await api<Attachment[]>(
          `${owner.path}/file-references`,
          { method: 'POST', body: JSON.stringify({ files: [...linking.values()] }), signal },
          context,
        )
        for (const [index, key] of [...linking.keys()].entries()) linked.set(key, created[index]!)
      }
      return loadNoteClipboard<File | Attachment>(note, async (reference) =>
        reference.base === context.base
          ? (ownedFile(reference) ?? linked.get(key(reference))!)
          : loadCanvasFile(reference, signal),
      )
    },
    store,
    local.length < files.length,
  )
}
