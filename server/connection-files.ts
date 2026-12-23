// Reading files for the Canvas server from the machine that holds them.
import { machines } from './machine.ts'
import { withoutFileLocation } from '../shared/content-candidates.ts'
import type { Connection } from './model.ts'

export interface ConnectionFile {
  filename: string
  size: number
  chunks: AsyncIterable<Uint8Array>
  close(): Promise<void>
}

const validPath = (path: string) =>
  (path.startsWith('/') || path.startsWith('~/')) &&
  path.length <= 8192 &&
  !/[\x00-\x1f\x7f-\x9f]/u.test(path)

/** A single bounded metadata check; no candidate file is opened or read. */
export async function regularConnectionFiles(
  connection: Connection,
  paths: string[],
  signal: AbortSignal,
): Promise<Map<string, string>> {
  signal.throwIfAborted()
  if (paths.length > 200 || paths.some((path) => !validPath(path)))
    throw new Error('Invalid file candidates')
  const candidates = paths.map((path) => {
    const bare = withoutFileLocation(path)
    return path === bare ? [path] : [path, bare]
  })
  let indexes: unknown
  try {
    indexes = await machines().request(
      connection,
      { operation: 'check-files', candidates },
      {
        signal,
        timeoutMs: 5_000,
      },
    )
  } catch {
    throw new Error(signal.aborted ? 'Scan cancelled' : 'Could not check connection files')
  }
  if (
    !Array.isArray(indexes) ||
    indexes.some(
      (value) =>
        !Array.isArray(value) ||
        value.length !== 2 ||
        !Number.isInteger(value[0]) ||
        !Number.isInteger(value[1]) ||
        !candidates[value[0]]?.[value[1]],
    )
  )
    throw new Error('Invalid file check response')
  return new Map(
    (indexes as Array<[number, number]>).map(([index, choice]) => [
      paths[index]!,
      candidates[index]![choice]!,
    ]),
  )
}

/** One user-selected file over the configured connection transport; no shell expansion. */
export async function readConnectionFile(
  connection: Connection,
  path: string,
  signal: AbortSignal,
): Promise<ConnectionFile> {
  if (!validPath(path)) throw new Error('Invalid file path')
  signal.throwIfAborted()
  const stream = await machines().stream(connection, { kind: 'file', path }, { signal })
  const close = async () => {
    stream.destroy()
  }
  try {
    const reader = stream[Symbol.asyncIterator]()
    let header = Buffer.alloc(0),
      remainder = Buffer.alloc(0)
    while (true) {
      signal.throwIfAborted()
      const chunk = await reader.next()
      if (chunk.done) throw new Error('Invalid file response')
      const bytes = Buffer.from(chunk.value),
        end = bytes.indexOf(10)
      header = Buffer.concat([header, end < 0 ? bytes : bytes.subarray(0, end)])
      if (header.length > 8192) throw new Error('Invalid file response')
      if (end >= 0) {
        remainder = bytes.subarray(end + 1)
        break
      }
    }
    const metadata = JSON.parse(header.toString()) as {
      filename?: unknown
      size?: unknown
      error?: unknown
    }
    if (typeof metadata?.error === 'string') throw new Error(metadata.error.slice(0, 200))
    if (
      typeof metadata.filename !== 'string' ||
      !metadata.filename ||
      !Number.isSafeInteger(metadata.size) ||
      (metadata.size as number) < 0
    )
      throw new Error('Invalid file response')
    const filename = metadata.filename,
      size = metadata.size as number
    async function* chunks() {
      let received = 0
      try {
        if (remainder.length) {
          signal.throwIfAborted()
          received += remainder.length
          if (received > size) throw new Error('File size changed while reading')
          yield remainder
        }
        while (true) {
          signal.throwIfAborted()
          const chunk = await reader.next()
          if (chunk.done) break
          received += chunk.value.length
          if (received > size) throw new Error('File size changed while reading')
          yield chunk.value
        }
        signal.throwIfAborted()
        if (received !== size) throw new Error('Incomplete file response')
      } finally {
        await close()
      }
    }
    return { filename, size, chunks: chunks(), close }
  } catch (error) {
    await close()
    throw error
  }
}
