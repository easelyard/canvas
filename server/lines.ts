import type { Duplex } from 'node:stream'

/** A value as one line of newline-delimited JSON. */
export const jsonLine = (value: object) => JSON.stringify(value) + '\n'

/** How long a peer may take to read its last line. */
const LAST_LINE_MS = 500

/** Ends a socket with one last line; it is destroyed soon after, whether or not that was read. */
export function endWith(socket: Duplex, value: object) {
  if (socket.destroyed) return
  if (!socket.writableEnded) socket.end(jsonLine(value))
  const timer = setTimeout(() => socket.destroy(), LAST_LINE_MS)
  timer.unref()
  socket.once('close', () => clearTimeout(timer))
}

/** A line, or bytes still waiting for their newline, longer than the reader allows. */
export class LineTooLong extends Error {
  constructor() {
    super('Line is too long')
  }
}

/**
 * Splits bytes into newline-ended lines as they arrive, for the newline-delimited JSON that
 * Canvas speaks with its CLI, herdr and herdr-core. Neither a line nor what waits for its
 * newline may be longer than `max` bytes.
 */
export class LineSplitter {
  private pending: Buffer = Buffer.alloc(0)
  private readonly max

  constructor(max: number) {
    this.max = max
  }
  /** The lines this chunk completes, without their newline. Throws `LineTooLong`. */
  push(chunk: Uint8Array): Buffer[] {
    this.pending = this.pending.length
      ? Buffer.concat([this.pending, chunk])
      : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    const lines: Buffer[] = []
    for (let end; (end = this.pending.indexOf(10)) >= 0;) {
      if (end > this.max) throw new LineTooLong()
      lines.push(this.pending.subarray(0, end))
      this.pending = this.pending.subarray(end + 1)
    }
    if (this.pending.length > this.max) throw new LineTooLong()
    return lines
  }
  /** What arrived after the last complete line. */
  get rest(): Buffer {
    return this.pending
  }
}

/**
 * Reads exact byte counts from a stream, in order, for the bytes a command sends after its
 * header. The stream's own iterator pauses and resumes it as the reader pulls.
 */
export function byteReader(stream: Duplex) {
  const chunks = stream.iterator({ destroyOnReturn: false })
  let rest: Buffer = Buffer.alloc(0)
  return async function* take(size: number): AsyncGenerator<Uint8Array> {
    while (size > 0) {
      if (!rest.length) {
        const next = await chunks.next()
        if (next.done) throw new Error('Transfer ended before its files')
        rest = next.value
      }
      const part = rest.subarray(0, size)
      rest = rest.subarray(part.length)
      size -= part.length
      yield part
    }
  }
}
