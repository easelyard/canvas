// Files Canvas places on the machine for a terminal to read, and their cleanup.
import { once } from 'node:events'
import { LineSplitter } from './lines.ts'
import { machines } from './machine.ts'
import type { Connection } from './model.ts'

export interface InboxFile {
  name: string
  size: number
}

export function validateInboxFile(value: InboxFile): void {
  if (
    !value ||
    typeof value.name !== 'string' ||
    !value.name ||
    Buffer.byteLength(value.name) > 246 ||
    /[/\\\x00-\x1f\x7f]/u.test(value.name) ||
    value.name === '.' ||
    value.name === '..' ||
    Buffer.from(value.name).toString() !== value.name ||
    !Number.isSafeInteger(value.size) ||
    value.size < 0
  )
    throw new Error('invalidFile')
}

/** Streams a file into the machine's private inbox and returns the path it landed on. */
export async function writeInboxFile(
  connection: Connection,
  file: InboxFile,
  bytes: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
  progress: (received: number) => void,
): Promise<string> {
  validateInboxFile(file)
  signal.throwIfAborted()
  const stream = await machines().stream(
    connection,
    { kind: 'inbox', name: file.name, size: file.size },
    { signal },
  )
  const lines = new LineSplitter(32 * 1024)
  const answer = Promise.withResolvers<string>()
  let settled = false
  const settle = (path?: string, error?: Error) => {
    if (settled) return
    settled = true
    if (path !== undefined) answer.resolve(path)
    else answer.reject(error ?? new Error('failed'))
  }
  void answer.promise.catch(() => {})
  stream.on('data', (chunk: Buffer) => {
    let complete: Buffer[]
    try {
      complete = lines.push(chunk)
    } catch {
      settle(undefined, new Error('invalidResponse'))
      stream.destroy()
      return
    }
    for (const line of complete) {
      try {
        const message = JSON.parse(line.toString('utf8')) as { path?: unknown; error?: unknown }
        if (typeof message?.error === 'string') settle(undefined, new Error('failed'))
        else if (
          typeof message.path === 'string' &&
          (message.path.startsWith('/') || /^[a-z]:[\\/]/iu.test(message.path)) &&
          !/[\x00-\x1f\x7f]/u.test(message.path)
        )
          settle(message.path)
        else throw new Error()
      } catch {
        settle(undefined, new Error('invalidResponse'))
        stream.destroy()
      }
    }
  })
  stream.once('error', () => settle(undefined, new Error('interrupted')))
  stream.once('close', () => settle(undefined, new Error('interrupted')))
  const cancelled = () => {
    stream.destroy()
    settle(undefined, new Error('cancelled'))
  }
  signal.addEventListener('abort', cancelled, { once: true })
  /** A destroyed stream never drains: the write waits for either, and goes on to the answer. */
  const drained = () =>
    Promise.race([once(stream, 'drain').catch(() => {}), once(stream, 'close').catch(() => {})])
  try {
    let sent = 0
    for await (const chunk of bytes) {
      signal.throwIfAborted()
      if (stream.destroyed) break
      sent += chunk.byteLength
      if (sent > file.size) throw new Error('sizeMismatch')
      if (!stream.write(chunk)) await drained()
      if (!settled) progress(sent)
    }
    if (sent !== file.size && !settled) throw new Error('incomplete')
    // The machine answers at the declared length: a WebSocket stream has no half-close to wait on.
    const path = await answer.promise
    stream.destroy()
    return path
  } catch (error) {
    stream.destroy()
    throw error instanceof Error ? error : new Error('failed')
  } finally {
    signal.removeEventListener('abort', cancelled)
  }
}

export async function removeInboxFiles(connection: Connection, paths: string[]): Promise<void> {
  if (!paths.length) return
  await machines()
    .request(connection, { operation: 'inbox-remove', paths }, { timeoutMs: 30_000 })
    .catch(() => {
      throw new Error('cleanupFailed')
    })
}
