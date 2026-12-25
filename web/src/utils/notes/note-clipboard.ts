import { divider, sectionText } from '../../../../shared/sections.ts'
import { parseFileReference, type CanvasFileReference } from '../files/file-reference.ts'
import type { Attachment } from '../../api/types.ts'
import type { PastePart } from '../../../../shared/paste.ts'
import {
  attachmentToken,
  attachmentTokens as attachmentPattern,
} from '../../../../shared/attachment.ts'
import { clipboardFormat } from '../clipboard-formats.ts'
import { t } from '../../plugins/i18n.ts'

export const NOTE_CLIPBOARD_TYPE = 'application/x-canvas-note'
/** An attachment this instance already stores, not a file pasted from another window's realm. */
export const isAttachment = (file: File | Attachment): file is Attachment => 'id' in file

export interface NoteClipboard {
  parts: Array<string | { reference: CanvasFileReference; filename: string }>
}

/** Preserve exactly the selected text and files; never put account tokens in the clipboard. */
export function noteClipboard(
  content: string,
  attachments: Attachment[],
  instance: { id: string; base: string },
): NoteClipboard {
  const byId = new Map(attachments.map((attachment) => [attachment.id, attachment])),
    parts: NoteClipboard['parts'] = []
  let offset = 0
  for (const match of content.matchAll(attachmentPattern)) {
    if (match.index > offset) parts.push(content.slice(offset, match.index))
    const attachment = byId.get(match[1]!)
    if (!attachment) throw new Error(t('fileTransfer.fileMissing'))
    parts.push({
      reference: {
        instance: instance.id,
        base: instance.base,
        attachmentId: attachment.id,
        hash: attachment.hash,
        filename: attachment.filename,
      },
      filename: attachment.filename,
    })
    offset = match.index + match[0].length
  }
  if (offset < content.length) parts.push(content.slice(offset))
  const copied = { parts }
  if (!parseNoteClipboard(JSON.stringify(copied))) throw new Error(t('terminal.richPaste.tooLarge'))
  return copied
}
export function clipboardText(note: NoteClipboard): string {
  return sectionText(
    note.parts.map((part) => (typeof part === 'string' ? part : part.filename)).join(''),
  )
}
/**
 * What a copy puts on the clipboard: its text, and the note itself when text alone would lose a
 * file or a section.
 */
export function copiedNote(...source: Parameters<typeof noteClipboard>) {
  const note = noteClipboard(...source)
  const plain = !source[0].includes(divider) && note.parts.every((part) => typeof part === 'string')
  return {
    text: clipboardText(note),
    formats: plain ? undefined : { [NOTE_CLIPBOARD_TYPE]: JSON.stringify(note) },
  }
}
export function parseNoteClipboard(value: string): NoteClipboard | undefined {
  if (value.length > 1024 * 1024) return
  try {
    const data = JSON.parse(value)
    if (!Array.isArray(data?.parts) || !data.parts.length || data.parts.length > 2048) return
    const parts: NoteClipboard['parts'] = []
    const files = new Set<string>()
    for (const part of data.parts) {
      if (typeof part === 'string') parts.push(part)
      else {
        const reference = parseFileReference(part?.reference)
        if (
          !reference ||
          typeof part.filename !== 'string' ||
          !part.filename ||
          part.filename.length > 255
        )
          return
        files.add(JSON.stringify(reference))
        if (files.size > 64) return
        parts.push({ reference, filename: part.filename })
      }
    }
    return { parts }
  } catch {
    /* Other clipboard formats remain ordinary text. */
  }
}
/** A copied note on the clipboard; `false` when one is there but cannot be read. */
export function readNoteClipboard(
  data: Pick<DataTransfer, 'types' | 'getData'> | null,
): NoteClipboard | false | undefined {
  const value = clipboardFormat(data, NOTE_CLIPBOARD_TYPE)
  return value === undefined ? undefined : (parseNoteClipboard(value) ?? false)
}

/** Resolve every asset before starting any target write; preserve repeated references and order. */
export async function loadNoteClipboard<T>(
  note: NoteClipboard,
  load: (reference: CanvasFileReference) => Promise<T>,
) {
  const files: T[] = [],
    parts: PastePart[] = []
  const indices = new Map<string, number>()
  for (const part of note.parts) {
    if (typeof part === 'string') {
      parts.push(part)
      continue
    }
    const key = JSON.stringify(part.reference)
    let index = indices.get(key)
    if (index === undefined) {
      index = files.length
      indices.set(key, index)
      files.push(await load(part.reference))
    }
    parts.push({ file: index, format: 'path' })
  }
  return { files, parts }
}

export function terminalNoteClipboard(value: { files: File[]; parts: PastePart[] }): {
  files: File[]
  parts?: PastePart[]
} {
  return value.parts.every((part) => typeof part !== 'string' || !part.trim())
    ? {
        files: value.parts.flatMap((part) =>
          typeof part === 'string' ? [] : [value.files[part.file]!],
        ),
      }
    : value
}

/** An existing note already owns these bytes; clipboard editing is a local transaction. */
export function reusedNoteClipboard(
  note: NoteClipboard,
  base: string,
  attachments: readonly Attachment[],
) {
  const owned = new Map(attachments.map((attachment) => [attachment.id, attachment]))
  if (
    note.parts.some(
      (part) =>
        typeof part !== 'string' &&
        (part.reference.base !== base ||
          !part.reference.attachmentId ||
          !owned.has(part.reference.attachmentId)),
    )
  )
    return
  const ids = new Set(
    note.parts.flatMap((part) => (typeof part === 'string' ? [] : [part.reference.attachmentId!])),
  )
  return {
    content: note.parts
      .map((part) =>
        typeof part === 'string' ? part : attachmentToken(part.reference.attachmentId!),
      )
      .join(''),
    attachments: [...ids].map((id) => owned.get(id)!),
  }
}
