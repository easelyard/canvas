import { idSource } from './ids.ts'

/** Where a browser reads stored content: its hash, then the filename that sets its type and name. */
export const blobUrl = (file: { hash: string; filename: string }) =>
  `/api/blobs/${file.hash}/${encodeURIComponent(file.filename)}`

/** The paths a media ticket may stand in for: stored content, a staged download or an archive. */
export const mediaPath = new RegExp(
  `^/api/(?:downloads/[A-Za-z0-9_-]{1,150}|blobs/[0-9a-f]{64}/[^/?#\\x00-\\x20]{1,800}|assets/${idSource('asset')}/archive)$`,
  'u',
)
