import { apiContext } from '../../api/api.ts'
import { instances } from '../instances/instances.ts'
import { sessionToken } from '../../utils/instances/instance-session.ts'
import { readReferencedFile, type CanvasFileReference } from '../../utils/files/file-reference.ts'
import { copyText } from '../clipboard.ts'
import { NOTE_CLIPBOARD_TYPE, type NoteClipboard } from '../../utils/notes/note-clipboard.ts'
import { beginCopyFeedback } from '../copy-feedback.ts'

function sourceAccess(id: string) {
  const instance = instances.value.find((value) => value.id === id)
  return instance ? { base: instance.base, token: sessionToken(instance) } : undefined
}
export function loadCanvasFile(reference: CanvasFileReference, signal: AbortSignal) {
  return readReferencedFile(reference, sourceAccess, signal)
}

/** A file card copies like a note holding only that file; PNG also offers its image to other apps. */
export function copyCanvasFile(
  { hash, filename }: Pick<CanvasFileReference, 'hash' | 'filename'>,
  instance: { id: string; base: string },
  document = globalThis.document,
): void {
  const source = sourceAccess(instance.id)
  if (!source || source.base !== instance.base || !source.token) {
    beginCopyFeedback()('failed')
    return
  }
  const reference = { instance: instance.id, base: instance.base, hash, filename }
  const note: NoteClipboard = { parts: [{ reference, filename }] }
  const clipboard = document.defaultView?.navigator.clipboard
  void copyText(filename, { [NOTE_CLIPBOARD_TYPE]: JSON.stringify(note) }, { document })
  if (
    !filename.toLowerCase().endsWith('.png') ||
    typeof ClipboardItem !== 'function' ||
    !clipboard?.write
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
      'text/plain': new Blob([filename], { type: 'text/plain' }),
    })
    void clipboard.write([item]).catch(() => {})
  } catch {
    /* The Canvas copy remains available. */
  }
}
