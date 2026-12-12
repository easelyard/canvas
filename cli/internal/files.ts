// Reading files on this machine for the Canvas server: one chosen file, or which paths are files.
import { constants } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { Refusal } from './refusal.ts'

const expandHome = (path: string) => (path.startsWith('~/') ? join(homedir(), path.slice(2)) : path)

/** Writes one header line, then exactly the file's bytes; a file that shrinks fails the copy. */
export async function readFileTo(argument: string | undefined, output: NodeJS.WritableStream) {
  const path = expandHome(argument || '')
  if (!isAbsolute(path)) throw new Refusal('An absolute file path is required')
  let file
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    throw new Refusal(
      code === 'ENOENT'
        ? 'File not found'
        : code === 'EACCES' || code === 'EPERM'
          ? 'Cannot read this file'
          : 'Could not read this file',
    )
  }
  try {
    const info = await file.stat()
    if (!info.isFile()) throw new Refusal('Choose a regular file')
    const write = (bytes: Uint8Array | string) =>
      new Promise<void>((resolve, reject) =>
        output.write(bytes, (error) => (error ? reject(error) : resolve())),
      )
    await write(JSON.stringify({ filename: basename(path), size: info.size }) + '\n')
    for (let remaining = info.size, position = 0; remaining;) {
      // A fresh buffer per chunk: a buffering consumer may hold the chunk after `write` returns.
      const buffer = Buffer.allocUnsafe(Math.min(65536, remaining))
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position)
      if (!bytesRead) throw new Refusal('The file changed while reading')
      await write(buffer.subarray(0, bytesRead))
      remaining -= bytesRead
      position += bytesRead
    }
  } finally {
    await file.close()
  }
}

/**
 * Which candidates name regular files: each candidate is a list of choices, and the first choice
 * that exists decides. Only metadata is read.
 */
export async function regularFiles(candidates: unknown): Promise<Array<[number, number]>> {
  if (
    !Array.isArray(candidates) ||
    !candidates.every(
      (choices) => Array.isArray(choices) && choices.every((c) => typeof c === 'string'),
    )
  )
    throw new Refusal('Invalid file candidates')
  const valid: Array<[number, number]> = []
  for (const [index, choices] of (candidates as string[][]).entries()) {
    for (const [choice, path] of choices.entries()) {
      const resolved = expandHome(path)
      try {
        if (isAbsolute(resolved) && (await stat(resolved)).isFile()) valid.push([index, choice])
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        break
      }
    }
  }
  return valid
}
