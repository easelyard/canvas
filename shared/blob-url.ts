/** Where a browser reads stored content: its hash, then the filename that sets its type and name. */
export const blobUrl = (file: { hash: string; filename: string }) =>
  `/api/blobs/${file.hash}/${encodeURIComponent(file.filename)}`

import { idSource } from './ids.ts'

/**
 * The paths a media ticket may stand in for: stored content, a background, a staged download or an
 * Asset's archive.
 */
export const mediaPath = new RegExp(
  `^/api/(?:(?:downloads|backgrounds)/[A-Za-z0-9_-]{1,150}|blobs/[0-9a-f]{64}/[^/?#\\x00-\\x20]{1,800}|assets/${idSource('asset')}/archive)$`,
  'u',
)
