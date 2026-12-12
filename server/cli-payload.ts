// The one-file Canvas CLI this server ships: its bytes, hash and managed path, or a build of
// the source checkout it runs from.
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

declare const __CANVAS_BUNDLE__: boolean | undefined
/** Built as one file: the CLI is this very file. From source, it runs the TypeScript entry. */
export const bundled = typeof __CANVAS_BUNDLE__ !== 'undefined'

export interface Payload {
  path: string
  hash: string
  bytes: Buffer
}
let payload: Promise<Payload> | undefined
/** The one-file CLI a machine runs: this bundle, or one built from the source checkout. */
export function cliPayload(): Promise<Payload> {
  return (payload ??= (async () => {
    if (bundled) {
      const path = fileURLToPath(import.meta.url),
        bytes = await readFile(path)
      return { path, bytes, hash: createHash('sha256').update(bytes).digest('hex') }
    }
    const { bundleCli } = await import('./cli-bundle.ts')
    const bytes = await bundleCli()
    const hash = createHash('sha256').update(bytes).digest('hex')
    const directory = join(tmpdir(), `canvas-cli-${process.getuid?.() ?? 'user'}`, hash),
      path = join(directory, 'canvas.mjs')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const partial = `${path}.${process.pid}.part`
    await writeFile(partial, bytes, { mode: 0o600 })
    await rename(partial, path)
    return { path, bytes, hash }
  })().catch((error) => {
    payload = undefined
    throw error
  }))
}

