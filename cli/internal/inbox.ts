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

const emit = (value: object) => process.stdout.write(JSON.stringify(value) + '\n')

/** Removes files this protocol wrote; anything else is refused. */
export async function removeInboxFiles(argument: string | undefined) {
  const base = inboxDirectory()
  await privateDirectory(base, 'Unsafe inbox')
  let paths: unknown
  try {
    paths = JSON.parse(argument || '')
  } catch {
    throw new Refusal('Invalid inbox path')
  }
  if (!Array.isArray(paths)) throw new Refusal('Invalid inbox path')
  for (const path of paths) {
    if (
      typeof path !== 'string' ||
      dirname(path) !== base ||
      !/^[a-f0-9]{8}_[^/]+$/u.test(basename(path))
    )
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
 * Receives exactly `size` bytes on stdin into the inbox under a random prefix, reporting each
 * received chunk and then the final path. Cancellation or a short or long upload leaves nothing.
 */
export async function writeInboxFile(name: string | undefined, sizeText: string | undefined) {
  const size = Number(sizeText)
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
  const output = await open(
    partial,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  )
  let finished: string | undefined
  const { promise: cancelled, reject } = Promise.withResolvers<never>()
  const stop = () => reject(new Refusal('Upload cancelled'))
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  void cancelled.catch(() => {})
  const work = (async () => {
    emit({ ready: true })
    let written = 0
    for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
      if (written + chunk.length > size) throw new Refusal('Excess upload bytes')
      await output.write(chunk)
      written += chunk.length
      emit({ received: written })
    }
    if (written !== size) throw new Refusal('Incomplete upload')
    await output.sync()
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
    await unlink(partial)
    await syncDirectory(base)
    emit({ path: finished })
  })()
  try {
    await Promise.race([work, cancelled])
  } catch (error) {
    if (finished) await unlink(finished).catch(() => {})
    throw error
  } finally {
    await output.close()
    await unlink(partial).catch(() => {})
  }
}
