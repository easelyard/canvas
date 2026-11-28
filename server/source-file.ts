import { runOperation, sourceOperation } from './source-cli.ts'
import { runSourceHelper } from './source-command.ts'
import { withoutFileLocation } from '../shared/content-candidates.ts'
import type { Source } from './state.ts'

export interface SourceFile {
  filename: string
  size: number
  chunks: AsyncIterable<Uint8Array>
  close(): Promise<void>
}

/** A single bounded metadata check; no candidate file is opened or read. */
export async function regularSourceFiles(
  source: Source,
  paths: string[],
  signal: AbortSignal,
): Promise<Map<string, string>> {
  signal.throwIfAborted()
  if (
    paths.length > 200 ||
    paths.some(
      (path) =>
        !(path.startsWith('/') || path.startsWith('~/')) ||
        path.length > 8192 ||
        /[\x00-\x1f\x7f-\x9f]/u.test(path),
    )
  )
    throw new Error('Invalid file candidates')
  const candidates = paths.map((path) => {
    const bare = withoutFileLocation(path)
    return path === bare ? [path] : [path, bare]
  })
  let indexes: unknown
  try {
    indexes = JSON.parse(
      await runOperation(source, 'check-files', [], {
        input: JSON.stringify(candidates),
        signal,
        timeoutMs: 5000,
      }),
    )
  } catch {
    throw new Error(signal.aborted ? 'Scan cancelled' : 'Could not check source files')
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

/** One user-selected file over the configured source transport; no shell expansion. */
export async function readSourceFile(
  source: Source,
  path: string,
  signal: AbortSignal,
): Promise<SourceFile> {
  if (
    !(path.startsWith('/') || path.startsWith('~/')) ||
    path.length > 8192 ||
    /[\x00-\x1f\x7f-\x9f]/u.test(path)
  )
    throw new Error('Invalid file path')
  signal.throwIfAborted()
  let stderr = '',
    failure: Error | undefined
  const command = await sourceOperation(source, 'read-file', [path])
  signal.throwIfAborted()
  const helper = runSourceHelper(command, {
    signal,
    failed(reason) {
      failure ||= new Error(
        reason === 'stalled' ? 'File read timed out' : 'File transfer cancelled',
      )
      helper.stop()
    },
  })
  const { child, renew } = helper
  // The helper reads nothing from Canvas.
  child.stdin.end()
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-1200)
  })
  child.once('error', () => {
    failure ||= new Error('Cannot connect to the source')
  })
  const done = helper.exited.then((code) => {
    if (code !== 0) failure ||= new Error(stderr.trim() || 'Could not read this file')
  })
  const close = async () => {
    helper.stop()
    child.stdout.destroy()
    await done
  }
  const reader = child.stdout[Symbol.asyncIterator]()
  let header = Buffer.alloc(0),
    remainder = Buffer.alloc(0)
  try {
    while (true) {
      signal.throwIfAborted()
      const chunk = await reader.next()
      if (chunk.done) {
        await done
        throw failure || new Error('Invalid file response')
      }
      renew()
      const bytes = Buffer.from(chunk.value),
        end = bytes.indexOf(10)
      header = Buffer.concat([header, end < 0 ? bytes : bytes.subarray(0, end)])
      if (header.length > 8192) throw new Error('Invalid file response')
      if (end >= 0) {
        remainder = bytes.subarray(end + 1)
        break
      }
    }
    const metadata: unknown = JSON.parse(header.toString())
    if (
      !metadata ||
      typeof metadata !== 'object' ||
      !('filename' in metadata) ||
      typeof metadata.filename !== 'string' ||
      !('size' in metadata) ||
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
          renew()
          received += chunk.value.length
          if (received > size) throw new Error('File size changed while reading')
          yield chunk.value
        }
        await done
        signal.throwIfAborted()
        if (failure) throw failure
        if (received !== size) throw new Error('Incomplete file response')
      } finally {
        await close()
      }
    }
    return { filename, size, chunks: chunks(), close }
  } catch (error) {
    await close()
    throw failure || error
  }
}
