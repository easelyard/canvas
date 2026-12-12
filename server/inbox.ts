import { LineSplitter } from './lines.ts'
import { runOperation, connectionOperation } from './source-cli.ts'
import { runConnectionHelper } from './source-command.ts'
import type { Connection } from './state.ts'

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

export async function writeInboxFile(
  connection: Connection,
  file: InboxFile,
  bytes: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
  progress: (received: number) => void,
): Promise<string> {
  validateInboxFile(file)
  signal.throwIfAborted()
  const lines = new LineSplitter(32768)
  let received = 0,
    path: string | undefined,
    settled = false
  const { promise: result, resolve, reject } = Promise.withResolvers<string>()
  // Attach immediately: a remote process can fail while the caller reads HTTP.
  void result.catch(() => {})
  const fail = (error: Error) => {
    if (settled) return
    settled = true
    helper.stop()
    reject(error)
  }
  // The same bounded writer runs locally and over SSH; only Canvas's private inbox is writable.
  const command = await connectionOperation(connection, 'inbox-write', [
    file.name,
    String(file.size),
  ])
  signal.throwIfAborted()
  const helper = runConnectionHelper(command, {
    signal,
    failed: (reason) => fail(new Error(reason === 'stalled' ? 'timeout' : 'cancelled')),
  })
  const { child, renew } = helper,
    stdin = child.stdin
  stdin.on('error', () => fail(new Error('interrupted')))
  child.on('error', () => fail(new Error('unreachable')))
  child.stderr.on('data', () => {})
  child.stdout.on('data', (chunk: Buffer) => {
    let complete: Buffer[]
    try {
      complete = lines.push(chunk)
    } catch {
      fail(new Error('invalidResponse'))
      return
    }
    for (const line of complete) {
      try {
        const message = JSON.parse(line.toString('utf8'))
        if (message.ready === true) {
          if (!settled) renew()
        } else if (
          Number.isSafeInteger(message.received) &&
          message.received >= received &&
          message.received <= file.size
        ) {
          received = message.received
          if (!settled) {
            renew()
            progress(received)
          }
        } else if (
          typeof message.path === 'string' &&
          message.path.startsWith('/') &&
          !/[\x00-\x1f\x7f]/u.test(message.path) &&
          message.path.endsWith('_' + file.name)
        )
          path = message.path
        else throw new Error()
      } catch {
        fail(new Error('invalidResponse'))
      }
    }
  })
  void helper.exited.then((code) => {
    if (settled) {
      // Cancellation can race the durable rename and final stdout message.
      // Reap a reported completed file after the writer has stopped as well.
      if (path) void removeInboxFiles(connection, [path]).catch(() => {})
      return
    }
    settled = true
    if (code === 0 && path && received === file.size) resolve(path)
    else {
      if (path) void removeInboxFiles(connection, [path]).catch(() => {})
      reject(new Error('failed'))
    }
  })
  try {
    const sending = (async () => {
      let sent = 0
      for await (const chunk of bytes) {
        signal.throwIfAborted()
        if (settled) return await result
        sent += chunk.byteLength
        if (sent > file.size) throw new Error('sizeMismatch')
        await new Promise<void>((ok, fail) =>
          stdin.write(chunk, (error) => (error ? fail(error) : ok())),
        )
      }
      if (sent !== file.size) throw new Error('incomplete')
      stdin.end()
      return await result
    })()
    return await Promise.race([result, sending])
  } catch (error) {
    fail(error instanceof Error ? error : new Error('failed'))
    return await result
  }
}

export async function removeInboxFiles(connection: Connection, paths: string[]): Promise<void> {
  if (!paths.length) return
  await runOperation(connection, 'inbox-remove', [JSON.stringify(paths)]).catch(() => {
    throw new Error('cleanupFailed')
  })
}
