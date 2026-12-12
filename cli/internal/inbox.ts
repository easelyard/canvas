// The private inbox: files Canvas places on this machine for a terminal to read.
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Refusal } from './refusal.ts'

export const inboxDirectory = () => join(homedir(), '.local/share/canvas/inbox')

/** A private directory owned by this account, created if missing. */
export async function privateDirectory(path: string, refusal: string) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const info = await lstat(path)
  if (!info.isDirectory() || info.uid !== process.getuid?.() || info.mode & 0o077)
    throw new Refusal(refusal)
}

async function syncDirectory(path: string) {
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY)
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

/** Removes files this protocol wrote; anything else is refused. */
export async function removeInboxFiles(paths: string[]) {
  const base = inboxDirectory()
  await privateDirectory(base, 'Unsafe inbox')
  for (const path of paths) {
    if (dirname(path) !== base || !/^[a-f0-9]{8}_[^/]+$/u.test(basename(path)))
      throw new Refusal('Invalid inbox path')
    try {
      const info = await lstat(path)
      if (!info.isFile() || info.uid !== process.getuid?.()) throw new Refusal('Unsafe inbox file')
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
    throw new Refusal('Invalid file')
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
      if (written + chunk.length > size) throw new Refusal('Excess upload bytes')
      await file.write(chunk)
      written += chunk.length
    }
    if (written !== size) throw new Refusal('Incomplete upload')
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
    if (!finished) throw new Refusal('Could not reserve filename')
    await syncDirectory(base)
    return finished
  } catch (error) {
    if (finished) await unlink(finished).catch(() => {})
    throw error
  } finally {
    await file.close().catch(() => {})
    await unlink(partial).catch(() => {})
  }
}
