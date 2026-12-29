import type { AssetStore } from './assets.ts'

export const DEFAULT_BACKGROUND_OPACITY = 0.35
export const MAX_BACKGROUND_BYTES = 50 * 1024 * 1024
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp'])
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

export class BackgroundError extends Error {
  readonly status

  constructor(message: string, status: 400 | 413 | 415) {
    super(message)
    this.status = status
  }
}

export function backgroundContentType(value: string | undefined): string {
  const type = value?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (!imageTypes.has(type)) throw new BackgroundError('Choose a PNG, JPEG or WebP image', 415)
  return type
}

export function storedBackgroundContentType(bytes: Uint8Array): string {
  const image = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (image.subarray(0, 8).equals(pngSignature)) return 'image/png'
  if (image.length >= 3 && image[0] === 255 && image[1] === 216 && image[2] === 255)
    return 'image/jpeg'
  if (
    image.length >= 12 &&
    image.toString('ascii', 0, 4) === 'RIFF' &&
    image.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'image/webp'
  throw new BackgroundError('Choose a PNG, JPEG or WebP image', 400)
}

/** The browser decodes the image. The server preserves its original bytes. */
function validateBackground(header: Uint8Array, expectedType: string): void {
  if (storedBackgroundContentType(header) !== expectedType)
    throw new BackgroundError('Image contents do not match the file type', 400)
}

/**
 * Streams a background upload directly into blob storage, checking the image signature on the
 * first 12 bytes and capping the upload at 50 MiB.
 */
export async function storeBackground<T>(
  request: Request,
  contentType: string | undefined,
  assets: Pick<AssetStore, 'beginBlob'>,
  reference: (hash: string) => T | Promise<T>,
  maxBytes = MAX_BACKGROUND_BYTES,
): Promise<T> {
  const expectedType = backgroundContentType(contentType)
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes)
    throw new BackgroundError('Background image must be 50 MiB or smaller', 413)
  if (!request.body) throw new BackgroundError('Choose an image', 400)
  const blob = await assets.beginBlob()
  try {
    const header = Buffer.alloc(12)
    let headerBytes = 0
    let checked = false
    let total = 0
    for await (const chunk of request.body) {
      request.signal?.throwIfAborted()
      if (!chunk.byteLength) continue
      total += chunk.byteLength
      if (total > maxBytes)
        throw new BackgroundError('Background image must be 50 MiB or smaller', 413)
      if (!checked) {
        const copy = Math.min(12 - headerBytes, chunk.byteLength)
        Buffer.from(chunk.buffer, chunk.byteOffset, copy).copy(header, headerBytes)
        headerBytes += copy
        if (headerBytes === 12) {
          validateBackground(header, expectedType)
          checked = true
        }
      }
      await blob.write(chunk)
    }
    if (!total) throw new BackgroundError('Choose an image', 400)
    if (!checked) validateBackground(header.subarray(0, headerBytes), expectedType)
    await blob.finish()
    request.signal?.throwIfAborted()
    return await blob.commit((hash) => reference(hash))
  } catch (error) {
    await blob.abort()
    throw error
  }
}
