// The one-file Canvas CLI this server ships: its bytes, hash and managed path, or a build of
// the source checkout it runs from.
import { hash as digest } from 'node:crypto'
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { owned, sealed } from '../cli/internal/ownership.ts'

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
      const path = import.meta.filename,
        bytes = await readFile(path)
      return { path, bytes, hash: digest('sha256', bytes) }
    }
    const { bundleCli } = await import('./cli-bundle.ts')
    const bytes = await bundleCli()
    const hash = digest('sha256', bytes)
    const root = join(tmpdir(), `canvas-cli-${process.getuid?.() ?? 'user'}`),
      directory = join(root, hash)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    // A shared temporary directory is only ours when it is ours: another account may plant one.
    for (const staged of [root, directory]) {
      const info = await lstat(staged)
      if (!info.isDirectory() || !owned(info) || !sealed(info, 0o077))
        throw new Error('Canvas CLI staging directory is not private')
    }
    const path = join(directory, 'canvas.mjs')
    const partial = `${path}.${process.pid}.part`
    // Exclusive creation never follows what another account left in the directory.
    await writeFile(partial, bytes, { mode: 0o600, flag: 'wx' })
    await rename(partial, path)
    return { path, bytes, hash }
  })().catch((error) => {
    payload = undefined
    throw error
  }))
}
