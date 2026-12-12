// Test fixtures: where stored content lives under a data directory.
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

export { blobUrl } from '../shared/blob-url.ts'

/** The file holding one blob. */
export const blobFile = (root: string, hash: string) => join(root, 'blobs', hash.slice(0, 2), hash)

/** Every stored blob's hash, sorted. */
export async function storedBlobs(root: string): Promise<string[]> {
  const hashes: string[] = []
  for (const prefix of await readdir(join(root, 'blobs')).catch(() => [] as string[]))
    hashes.push(...(await readdir(join(root, 'blobs', prefix)).catch(() => [] as string[])))
  return hashes.sort()
}

/** Uploads still being written, which no failed or cancelled transfer may leave behind. */
export async function partials(root: string): Promise<string[]> {
  return (await readdir(join(root, 'tmp')).catch(() => [] as string[])).filter((name) =>
    name.endsWith('.part'),
  )
}
