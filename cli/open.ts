// `canvas open`: send a file, directory or web address from this terminal to Canvas.
import { constants, type Stats } from 'node:fs'
import { open as openFile, realpath, type FileHandle } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import type { Socket } from 'node:net'
import {
  CanvasError,
  connectBridge,
  Lines,
  routingError,
  send,
  settingRefusal,
  terminalBridge,
  terminalIdentity,
  type Runtime,
  type TerminalIdentity,
} from './terminal.ts'

/** Bridge refusals become fixed messages: server text could hold controls or the bridge secret. */
export function rejectedResponse(
  identity: TerminalIdentity,
  result: Record<string, unknown>,
  started: boolean,
): CanvasError {
  const reason = typeof result.reason === 'string' ? result.reason : undefined
  const refused = settingRefusal(result)
  if (refused) return refused
  if (reason === 'not-attached')
    return routingError(identity, 'no Canvas browser is showing this terminal')
  if (reason === 'pane-unavailable') return routingError(identity, 'herdr pane is unavailable')
  const messages: Record<string, string> = {
    cancelled: 'copy cancelled',
    'not-started': 'copy did not start',
    'timed-out': 'copy timed out',
    disconnected: 'copy connection closed',
    'invalid-transfer': 'file transfer failed',
  }
  return new CanvasError(
    (reason && messages[reason]) || (started ? 'file transfer failed' : 'open request rejected'),
  )
}

const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
export function formatBytes(value: number) {
  for (const unit of units) {
    if (value < 1024 || unit === 'PiB')
      return unit === 'B' ? `${value.toFixed(0)} ${unit}` : `${value.toFixed(1)} ${unit}`
    value /= 1024
  }
  return ''
}

/** One redrawn progress line on a terminal's stderr; silent elsewhere. */
export class Progress {
  private width = 0
  constructor(private readonly stream: NodeJS.WriteStream = process.stderr) {}
  private get enabled() {
    return !!this.stream.isTTY
  }
  private draw(text: string) {
    if (!this.enabled) return
    this.stream.write('\r' + text + ' '.repeat(Math.max(0, this.width - text.length)))
    this.width = text.length
  }
  waiting() {
    this.draw('Copying to Canvas...')
  }
  update(transferred: number, size: number) {
    const fraction = size ? transferred / size : 1,
      filled = Math.min(24, Math.floor(fraction * 24))
    this.draw(
      `Copying [${'='.repeat(filled)}${' '.repeat(24 - filled)}] ${(fraction * 100).toFixed(0).padStart(3)}%  ${formatBytes(transferred)} / ${formatBytes(size)}`,
    )
  }
  finish() {
    if (this.enabled && this.width) this.stream.write('\n')
    this.width = 0
  }
}

/** How long each stage of an open may wait; tests shorten these in place. */
export const openTimeouts = {
  /** The server may take this long to start receiving a file. */
  start: 70_000,
  /** A started copy may go this long without an acknowledged byte. */
  idle: 65_000,
  /** A directory or web address must reach the browser within this. */
  reference: 15_000,
}

/**
 * Copies a file to Canvas while reading the server's acknowledgements. The server reports bytes it
 * wrote to staging; a writable socket alone is not progress, since an SSH buffer can accept data
 * while storage is stuck. Timeouts measure inactivity, so a progressing copy has no total limit.
 */
export async function transferFile(
  identity: TerminalIdentity,
  socket: Socket,
  file: FileHandle,
  size: number,
  progress = new Progress(),
): Promise<void> {
  const timeouts = openTimeouts
  const invalid = () => new CanvasError('invalid copy response')
  let started = false,
    acknowledged = 0,
    sent = 0,
    deadline = Date.now() + timeouts.start,
    replies = '',
    failure: Error | undefined,
    done = false,
    wake: (() => void) | undefined
  const fail = (error: Error) => {
    failure ??= error
    wake?.()
  }
  const handle = (result: unknown) => {
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw invalid()
    const reply = result as Record<string, unknown>
    if (reply.ok === false) throw rejectedResponse(identity, reply, started)
    const state = reply.state
    if (!started) {
      if (state === 'offered' && !('ok' in reply)) {
        if (reply.transferred !== 0 || reply.size !== size) throw invalid()
        return
      }
      if (
        reply.ok !== true ||
        state !== 'transferring' ||
        reply.transferred !== 0 ||
        reply.size !== size
      )
        throw invalid()
      started = true
      deadline = Date.now() + timeouts.idle
      progress.update(0, size)
      wake?.()
      return
    }
    if (reply.ok === true && state === 'completed') {
      if (
        sent !== size ||
        !socket.writableEnded ||
        reply.transferred !== size ||
        reply.size !== size
      )
        throw invalid()
      progress.update(size, size)
      done = true
      return
    }
    const transferred = reply.transferred
    if (
      state !== 'transferring' ||
      'ok' in reply ||
      !Number.isSafeInteger(transferred) ||
      (transferred as number) < acknowledged ||
      (transferred as number) > sent ||
      reply.size !== size
    )
      throw invalid()
    if ((transferred as number) > acknowledged) {
      acknowledged = transferred as number
      deadline = Date.now() + timeouts.idle
      progress.update(acknowledged, size)
    }
  }
  socket.on('data', (chunk: Buffer) => {
    replies += chunk.toString('utf8')
    try {
      for (let end = replies.indexOf('\n'); end >= 0; end = replies.indexOf('\n')) {
        const line = replies.slice(0, end)
        replies = replies.slice(end + 1)
        if (line.length > 8192) throw invalid()
        let value: unknown
        try {
          value = JSON.parse(line)
        } catch {
          throw invalid()
        }
        handle(value)
      }
      if (replies.length > 8192) throw invalid()
    } catch (error) {
      fail(error as Error)
    }
    wake?.()
  })
  socket.on('end', () => fail(new CanvasError('copy connection closed')))
  socket.on('error', () => fail(new CanvasError('copy connection closed')))
  const sleep = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.max(0, deadline - Date.now()))
      wake = () => {
        clearTimeout(timer)
        wake = undefined
        resolve()
      }
    })
  progress.waiting()
  try {
    const buffer = Buffer.alloc(65536)
    for (;;) {
      if (done) return
      if (failure) throw failure
      if (Date.now() >= deadline)
        throw new CanvasError(started ? 'copy timed out' : 'copy did not start')
      if (!started || socket.writableEnded || socket.writableNeedDrain) {
        // A full socket buffer still reads cancellations: replies wake this wait.
        if (socket.writableNeedDrain) socket.once('drain', () => wake?.())
        await sleep()
        continue
      }
      if (sent === size) {
        socket.end()
        continue
      }
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - sent), sent)
      if (!bytesRead) throw new CanvasError('file changed during transfer')
      sent += bytesRead
      socket.write(Buffer.from(buffer.subarray(0, bytesRead)))
    }
  } finally {
    progress.finish()
  }
}

/** Sends a directory or web address and waits for the browser to receive it. */
export async function openReference(
  identity: TerminalIdentity,
  socket: Socket,
  header: Record<string, unknown>,
) {
  const noun = header.kind === 'url' ? 'web address' : 'directory'
  if (process.stderr.isTTY) process.stderr.write(`Opening ${noun} in Canvas...\n`)
  const lines = new Lines(socket, 8192)
  // A bridge that closes at once may fail this write; either way the reply cannot come.
  await send(socket, header).catch((error) => {
    if (error instanceof CanvasError) throw error
    throw new CanvasError('open connection closed')
  })
  socket.end()
  const result = await lines.next(openTimeouts.reference, {
    timeout: 'open request timed out',
    closed: 'open connection closed',
    invalid: 'invalid open response',
    tooLarge: 'invalid open response',
  })
  if (result.ok === true) return
  if (result.ok !== false) throw new CanvasError('invalid open response')
  if (result.reason === 'editor-unavailable')
    throw new CanvasError('VS Code connection is unavailable')
  if (result.reason === 'url-unavailable') throw new CanvasError('web address could not be opened')
  if (result.reason === 'not-started') throw new CanvasError(`browser did not receive this ${noun}`)
  throw rejectedResponse(identity, result, false)
}

function webAddress(value: string): string {
  try {
    const url = new URL(value)
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password ||
      value.length > 8192 ||
      /[\x00-\x20\x7f]/u.test(value)
    )
      throw new Error()
    return value
  } catch {
    throw new CanvasError('invalid web address')
  }
}

export async function openUrl(value: string, runtime?: Runtime) {
  const url = webAddress(value)
  const identity = await terminalIdentity(runtime)
  const bridge = await terminalBridge(identity)
  const socket = await connectBridge(bridge)
  try {
    await openReference(identity, socket, {
      version: 1,
      secret: bridge.secret,
      nativeSocket: identity.nativeSocket,
      paneId: identity.pane,
      kind: 'url',
      url,
    })
  } finally {
    socket.destroy()
  }
}

export async function openPath(value: string, runtime?: Runtime) {
  let path = resolve(value),
    file: FileHandle | undefined,
    info: Stats
  try {
    file = await openFile(path, constants.O_RDONLY | constants.O_NONBLOCK)
    info = await file.stat()
    if (!info.isDirectory() && !info.isFile()) throw new CanvasError('choose a file or directory')
    if (info.isDirectory()) {
      await file.close()
      file = undefined
      path = await realpath(path)
    }
  } catch (error) {
    await file?.close()
    if (error instanceof CanvasError) throw error
    throw new CanvasError(
      (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? 'file not found'
        : 'cannot read this file',
    )
  }
  try {
    const identity = await terminalIdentity(runtime)
    const bridge = await terminalBridge(identity)
    const socket = await connectBridge(bridge)
    try {
      const header = {
        version: 1,
        secret: bridge.secret,
        nativeSocket: identity.nativeSocket,
        paneId: identity.pane,
      }
      if (!file) {
        if (/[\x00-\x1f\x7f]/u.test(path)) throw new CanvasError('invalid directory path')
        return await openReference(identity, socket, { ...header, kind: 'directory', path })
      }
      await send(socket, {
        ...header,
        kind: 'file',
        path,
        filename: basename(path),
        size: info.size,
      })
      await transferFile(identity, socket, file, info.size).catch((error) => {
        // A preview needs a browser showing this terminal; a kept copy does not.
        if (
          error instanceof CanvasError &&
          error.message.startsWith('no Canvas browser is showing this terminal\n')
        )
          throw routingError(
            identity,
            'no Canvas browser is showing this terminal; run canvas assets push to keep the file instead',
          )
        throw error
      })
    } finally {
      socket.destroy()
    }
  } finally {
    await file?.close()
  }
}
