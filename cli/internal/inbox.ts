// The private inbox: files Canvas places on this machine for a terminal to read.
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { CanvasError } from '../errors.ts'
import { owned, sealed, windows } from './ownership.ts'

export const inboxDirectory = () => join(homedir(), '.local/share/canvas/inbox')

/** A private directory owned by this account, created if missing. */
export async function privateDirectory(path: string, refusal: string) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const info = await lstat(path)
  if (!info.isDirectory() || !owned(info) || !sealed(info, 0o077)) throw new CanvasError(refusal)
}

async function syncDirectory(path: string) {
  await using directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY)
  await directory.sync()
}

/** Removes files this protocol wrote; anything else is refused. */
export async function removeInboxFiles(paths: string[]) {
  const base = inboxDirectory()
  await privateDirectory(base, 'Unsafe inbox')
  for (const path of paths) {
    if (dirname(path) !== base || !/^[a-f0-9]{8}_[^/]+$/u.test(basename(path)))
      throw new CanvasError('Invalid inbox path')
    try {
      const info = await lstat(path)
      if (!info.isFile() || !owned(info)) throw new CanvasError('Unsafe inbox file')
      await unlink(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}

/**
 * Receives exactly `size` bytes into the inbox under a random prefix and returns the final path.
 * A short or long upload leaves nothing behind.
 */
export async function writeInboxFile(
  name: string,
  size: number,
  input: AsyncIterable<Uint8Array>,
): Promise<string> {
  if (
    !name ||
    Buffer.byteLength(name) > 246 ||
    /[/\\\x00-\x1f\x7f]/u.test(name) ||
    name === '.' ||
    name === '..' ||
    !Number.isSafeInteger(size) ||
    size < 0
  )
    throw new CanvasError('Invalid file')
  const base = inboxDirectory()
  await privateDirectory(base, 'Unsafe inbox')
  const partial = join(base, '.' + randomBytes(16).toString('hex') + '.part')
  const file = await open(
    partial,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  )
  let finished: string | undefined
  try {
    let written = 0
    for await (const chunk of input) {
      if (written + chunk.length > size) throw new CanvasError('Excess upload bytes')
      await file.write(chunk)
      written += chunk.length
    }
    if (written !== size) throw new CanvasError('Incomplete upload')
    await file.sync()
    for (let attempt = 0; attempt < 32 && !finished; attempt++) {
      const candidate = join(base, randomBytes(4).toString('hex') + '_' + name)
      try {
        await link(partial, candidate)
        finished = candidate
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    if (!finished) throw new CanvasError('Could not reserve filename')
    // Windows has no directory fsync; the file itself was synced above.
    if (!windows) await syncDirectory(base)
    return finished
  } catch (error) {
    if (finished) await unlink(finished).catch(() => {})
    throw error
  } finally {
    await file.close().catch(() => {})
    await unlink(partial).catch(() => {})
  }
}
