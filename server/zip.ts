import zlib from 'node:zlib'
import type { AssetFileView, AssetView } from '../shared/assets.ts'
import type { AssetStore } from './assets.ts'
import { contentDisposition, type DownloadResponse } from './media.ts'

/** Both direct downloads and media tickets serve the same streaming, uncompressed archive. */
export function assetArchive(
  asset: AssetView,
  store: Pick<AssetStore, 'readBlob'>,
): DownloadResponse {
  async function* read({ path, current }: AssetFileView) {
    const body = await store.readBlob(current.hash, current.size)
    if (!body) throw new Error(`File missing from storage: ${path}`)
    let size = 0
    for await (const chunk of body as AsyncIterable<Buffer>) {
      size += chunk.length
      yield chunk
    }
    if (size !== current.size) throw new Error(`File changed in storage: ${path}`)
  }

  // Media tickets require an exact length. Each streamed entry has a local header with
  // Zip64 sizes, a descriptor and a directory record. The name appears twice.
  let length = 22
  const entries = asset.files.map((file) => {
    length += 30 + 20 + 24 + 46 + 2 * Buffer.byteLength(file.path) + file.current.size
    // DOS time has two-second precision. Finer times add variable-length extra fields.
    const modified = new Date(Math.floor(file.current.createdAt / 2000) * 2000)
    return zlib.ZipEntry.createStream(file.path, read(file), { method: 'store', modified })
  })
  if (length >= 0xffff_ffff || entries.length >= 0xffff)
    throw new Error('This Asset is too large to download as one archive')
  return {
    body: zlib.createZipArchive(entries),
    headers: {
      'Content-Type': 'application/zip',
      'Content-Length': String(length),
      'Content-Disposition': contentDisposition(`${asset.name}.zip`),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  }
}
