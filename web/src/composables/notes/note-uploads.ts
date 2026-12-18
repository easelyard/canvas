import { shallowReactive, watch } from 'vue'
import {
  api,
  apiContext,
  apiRevision,
  apiUpload,
  requireCurrentApi,
  segment,
} from '../../api/api.ts'
import { reportDownloadError } from '../files/downloads.ts'
import { loadCanvasFile } from '../../utils/files/file-transfer.ts'
import { attachmentToken } from '../../utils/notes/note-document.ts'
import type { NoteRange } from '../../utils/notes/note-editing.ts'
import {
  loadNoteClipboard,
  reusedNoteClipboard,
  type NoteClipboard,
} from '../../utils/notes/note-clipboard.ts'
import { pendingWrites } from '../pending-writes.ts'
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
  insert?: (value: NoteInsertion) => boolean
}
const pending = shallowReactive(new Map<string, NoteUpload>())
export function noteUpload(owner: NoteOwner) {
  return pending.get(owner.key)
}
watch(apiRevision, () => {
  for (const upload of pending.values()) upload.controller.abort()
  pending.clear()
})

/** Uploads belong to the note, so changing its canvas representation does not cancel them. */
async function upload(
  owner: NoteOwner,
  offset: number,
  end: number,
  replaced: string,
  filenames: string[],
  prepare: (
    signal: AbortSignal,
  ) => Promise<{ files: (File | Attachment)[]; parts: PastePart[]; split?: boolean }>,
  insert: (value: NoteInsertion) => void,
  uploading = true,
) {
  if (pending.has(owner.key)) return
  const context = apiContext(),
    task = shallowReactive<NoteUpload>({
      offset,
      end,
      replaced,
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
    const incoming = files.filter((file) => file instanceof File)
    task.name = incoming.length === 1 ? incoming[0]!.name : ''
    task.fileCount = incoming.length
    task.total = incoming.reduce((total, file) => total + file.size, 0)
    let transferred = 0
    for (const file of files) {
      requireCurrentApi(context)
      signal.throwIfAborted()
      if (!(file instanceof File)) {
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
    const target = task.insert
    pending.delete(owner.key)
    pendingWrites.stop(owner.key, 'upload')
    if (!target?.(value)) insert(value)
  } catch (error) {
    if (!task.controller.signal.aborted && !context.signal.aborted) reportDownloadError(error)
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
  insert: (value: NoteInsertion) => void,
) {
  return upload(
    owner,
    range.offset,
    range.end,
    range.replaced,
    value.files.map((file) => file.name),
    async () => value,
    insert,
  )
}
export function uploadNoteAttachment(
  owner: NoteOwner,
  file: File,
  range: NoteRange,
  insert: (value: NoteInsertion) => void,
) {
  return upload(
    owner,
    range.offset,
    range.end,
    range.replaced,
    [file.name],
    async () => ({ files: [file], parts: [{ file: 0, format: 'path' }] }),
    insert,
  )
}
export function pasteNoteAttachments(
  owner: NoteOwner,
  note: NoteClipboard,
  offset: number,
  end: number,
  replaced: string,
  insert: (value: NoteInsertion) => void,
  ownedAttachments: readonly Attachment[] = [],
) {
  if (pending.has(owner.key)) return
  const context = apiContext(),
    reused = reusedNoteClipboard(note, context.base, ownedAttachments)
  if (reused) {
    insert({ ...reused, offset, end, replaced })
    return
  }
  const owned = new Map(ownedAttachments.map((attachment) => [attachment.id, attachment]))
  const key = (file: { hash: string; filename: string }) => `${file.hash}/${file.filename}`
  // This instance stores the content already: attach it by hash, without copying bytes.
  const local = [
    ...new Map(
      note.parts.flatMap((part) =>
        typeof part !== 'string' &&
        part.reference.base === context.base &&
        !(part.reference.attachmentId && owned.has(part.reference.attachmentId))
          ? [
              [
                key(part.reference),
                { hash: part.reference.hash, filename: part.reference.filename },
              ],
            ]
          : [],
      ),
    ).values(),
  ]
  const linked = new Map<string, Attachment>()
  const uploading = note.parts.some(
    (part) => typeof part !== 'string' && part.reference.base !== context.base,
  )
  const filenames = note.parts.flatMap((part) => (typeof part === 'string' ? [] : [part.filename]))
  return upload(
    owner,
    offset,
    end,
    replaced,
    filenames,
    async (signal) => {
      if (local.length) {
        const attachments = await api<Attachment[]>(
          `${owner.path}/file-references`,
          { method: 'POST', body: JSON.stringify({ files: local }), signal },
          context,
        )
        local.forEach(
          (file, index) => attachments[index] && linked.set(key(file), attachments[index]),
        )
      }
      return loadNoteClipboard<File | Attachment>(note, (reference) => {
        if (reference.base !== context.base) return loadCanvasFile(reference, signal)
        const attachment =
          (reference.attachmentId && owned.get(reference.attachmentId)) ||
          linked.get(key(reference))
        if (!attachment) throw new Error('fileTransfer.fileMissing')
        return Promise.resolve(attachment)
      })
    },
    insert,
    uploading,
  )
}
