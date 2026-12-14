import { apiContext } from '../../api/api.ts'
import { instances } from '../../composables/instances/instances.ts'
import { sessionToken } from '../instances/instance-session.ts'
import { readReferencedFile, type CanvasFileReference } from './file-reference.ts'
import { copyText } from '../clipboard.ts'
import { NOTE_CLIPBOARD_TYPE, type NoteClipboard } from '../notes/note-clipboard.ts'
import { beginCopyFeedback } from '../copy-feedback.ts'
import type { Attachment } from '../../api/types.ts'

function sourceAccess(id: string) {
  const instance = instances.value.find((value) => value.id === id)
  return instance ? { base: instance.base, token: sessionToken(instance) } : undefined
}
/** A reference to stored content; `asset.id` is the note attachment it came from, if any. */
export const fileReference = (
  asset: { id?: string; hash: string; filename: string },
  instance: { id: string; base: string },
): CanvasFileReference => ({
  instance: instance.id,
  base: instance.base,
  ...(asset.id ? { attachmentId: asset.id } : {}),
  hash: asset.hash,
  filename: asset.filename,
})
export function loadCanvasFile(reference: CanvasFileReference, signal: AbortSignal) {
  return readReferencedFile(reference, sourceAccess, signal)
}

/** A file card copies like a note holding only that file; PNG also offers its image to other apps. */
export function copyCanvasFile(
  attachment: Pick<Attachment, 'hash' | 'filename'> & { id?: string },
  instance: { id: string; base: string },
): void {
  const reference = fileReference(attachment, instance),
    source = sourceAccess(reference.instance)
  if (!source || source.base !== reference.base || !source.token) {
    beginCopyFeedback()('failed')
    return
  }
  const note: NoteClipboard = { parts: [{ reference, filename: attachment.filename }] }
  void copyText(attachment.filename, { [NOTE_CLIPBOARD_TYPE]: JSON.stringify(note) })
  if (
    !attachment.filename.toLowerCase().endsWith('.png') ||
    typeof ClipboardItem !== 'function' ||
    !navigator.clipboard?.write
  )
    return
  const context = apiContext()
  try {
    // Construct the item during the click gesture. A granted image write replaces
    // the Canvas copy, so other apps receive the image and Canvas pastes it as a
    // new file; a denied write keeps the linked Canvas copy.
    const blob = loadCanvasFile(reference, context.signal)
    void blob.catch(() => {})
    const item = new ClipboardItem({
      'image/png': blob,
      'text/plain': new Blob([attachment.filename], { type: 'text/plain' }),
    })
    void navigator.clipboard.write([item]).catch(() => {})
  } catch {
    /* The Canvas copy remains available. */
  }
}
