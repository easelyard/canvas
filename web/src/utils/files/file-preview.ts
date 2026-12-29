import { supports as supportsOffice } from '@easelyard/folio/formats'
import mimeTypes from 'mime'

export type FilePreview = 'image' | 'audio' | 'video' | 'pdf' | 'office' | 'cast' | 'text' | 'file'

/** Rendering and codec support belong to the browser. Unknown bytes are tried
 * as bounded plain text; a decoding failure falls back to the original file. A terminal
 * recording (asciicast), whoever made it, plays as one. */
export function filePreview(file: { filename: string; mime?: string }): FilePreview {
  if (/\.cast$/iu.test(file.filename)) return 'cast'
  // The registry maps TypeScript to MPEG-TS. Let the text reader check the bytes.
  if (/\.m?ts$/iu.test(file.filename)) return 'text'
  if (supportsOffice(file.filename)) return 'office'
  const registered = mimeTypes.getType(file.filename)
  const mime = registered || file.mime?.split(';')[0] || 'application/octet-stream'
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('audio/')) return 'audio'
  if (mime.startsWith('video/')) return 'video'
  if (mime === 'application/pdf') return 'pdf'
  if (
    mime.startsWith('text/') ||
    /^application\/(?:json|javascript|xml|yaml|toml|x-sh|x-shellscript|x-httpd-php)$|\+(?:json|xml)$/.test(
      mime,
    )
  )
    return 'text'
  return mime === 'application/octet-stream' && !registered ? 'text' : 'file'
}
