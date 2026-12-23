// What every CLI command shares: its errors and the terminal it runs in.
import { readlink, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { Duplex } from 'node:stream'
import { herdrEndpoint, isNamedPipe, isSocketPath } from '../shared/socket-path.ts'

/** A failure the CLI reports as `canvas: <message>`; never server text or socket details. */
export class CanvasError extends Error {}
/** A wrong invocation, reported with exit status 2. */
export class UsageError extends Error {}

/** Where in Canvas a person changes what a connection's CLI may do. */
const SETTINGS = 'Canvas: Edit connection › CLI'
const settingRefusals: Record<string, string> = {
  'cli-file-preview': `file preview is off for this connection (${SETTINGS} › File preview)`,
  'cli-web-preview': `web preview is off for this connection (${SETTINGS} › Web preview)`,
  'cli-assets': `Assets are off for this connection (${SETTINGS} › Assets)`,
  'cli-assets-scope': `that Asset is not one of this connection's (${SETTINGS} › Assets)`,
  'cli-automation': `automation is off for this connection (${SETTINGS} › Automation)`,
}
/** A refusal by the connection's CLI settings, naming the setting a person can change. */
export function settingRefusal(reply: Record<string, unknown>): CanvasError | undefined {
  const message = typeof reply.reason === 'string' ? settingRefusals[reply.reason] : undefined
  return message ? new CanvasError(message) : undefined
}

export type Runtime = 'hc' | 'herdr'

/**
 * A path with every symbolic link resolved, including one whose target does not exist yet, like
 * Python's os.path.realpath. A missing path keeps its remaining components as written.
 */
async function canonical(path: string, depth = 0): Promise<string> {
  if (isNamedPipe(path)) return path
  try {
    return await realpath(path)
  } catch {
    if (depth > 40) return path
    const target = await readlink(path).catch(() => undefined)
    if (target !== undefined) return canonical(resolve(dirname(path), target), depth + 1)
    const parent = dirname(path)
    return parent === path ? path : join(await canonical(parent, depth + 1), basename(path))
  }
}

const names = (runtime: Runtime) =>
  runtime === 'hc'
    ? (['HC_TERMINAL_SOCKET', 'HC_TERMINAL_ID'] as const)
    : (['HERDR_SOCKET_PATH', 'HERDR_PANE_ID'] as const)
/** Whether this process carries a pane identity of that runtime. */
const carries = (runtime: Runtime, env: NodeJS.ProcessEnv) =>
  names(runtime).some((name) => !!env[name])

/** Which runtime's identity this process carries; `selected` comes from --origin-runtime. */
export function identityRuntime(selected?: Runtime, env = process.env): Runtime {
  if (selected) return selected
  const core = carries('hc', env),
    tui = carries('herdr', env)
  if (core && tui)
    throw new CanvasError(
      'both Core and TUI identities are present; specify --origin-runtime hc or --origin-runtime herdr',
    )
  return core ? 'hc' : 'herdr'
}

export interface TerminalIdentity {
  runtime: Runtime
  nativeSocket: string
  /** Empty when the process runs outside any pane (a daemon, a tmux-like session). */
  pane: string
}

/** The native socket and pane this command runs in, from this process's own environment. */
export async function terminalIdentity(
  selected?: Runtime,
  env = process.env,
): Promise<TerminalIdentity> {
  const runtime = identityRuntime(selected, env)
  const [socketKey, paneKey] = names(runtime)
  const raw = env[socketKey] || ''
  const socket = runtime === 'herdr' ? herdrEndpoint(raw) : raw
  const pane = env[paneKey] || ''
  if (
    socket &&
    pane &&
    isSocketPath(socket) &&
    pane.length <= 256 &&
    !/[\x00-\x1f\x7f]/u.test(pane)
  )
    return { runtime, nativeSocket: await canonical(socket), pane }
  throw new CanvasError('run this command inside a connected terminal')
}

/** A runtime's own socket on this machine, found as Canvas finds it, with no pane. */
async function runtimeIdentity(runtime: Runtime, env: NodeJS.ProcessEnv) {
  const socket =
    runtime === 'hc'
      ? await (await import('../server/core/endpoint.ts')).localCoreSocket({}, env)
      : (await import('../server/herdr/api.ts')).herdrSocketPaths({}, env).api
  return { runtime, nativeSocket: await canonical(socket), pane: '' }
}

/**
 * The runtime a command outside any pane names: the first one this machine runs. Assets and
 * automation outside a pane belong to the connection alone; the runtime only says where they are.
 */
export async function machineIdentity(
  selected?: Runtime,
  env = process.env,
): Promise<TerminalIdentity | undefined> {
  if (carries('hc', env) || carries('herdr', env)) return terminalIdentity(selected, env)
  const found = (
    await Promise.all(
      (selected ? [selected] : (['herdr', 'hc'] as const)).map((runtime) =>
        runtimeIdentity(runtime, env).catch(() => undefined),
      ),
    )
  ).filter((identity) => identity !== undefined)
  return found[0]
}

/** A JSON string with everything outside printable ASCII escaped, so no control reaches a terminal. */
export const quoted = (value: string) =>
  JSON.stringify(value).replace(
    /[\u007f-\uffff]/gu,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  )

/** An error that names this terminal's identity, so a daemon caller can see what it passed. */
export function routingError(identity: TerminalIdentity | undefined, message: string): CanvasError {
  if (!identity) return new CanvasError(message)
  const [socketKey, paneKey] = names(identity.runtime)
  return new CanvasError(
    identity.pane
      ? `${message}\n  ${socketKey}=${quoted(identity.nativeSocket)} ${paneKey}=${quoted(identity.pane)}`
      : `${message}\n  socket=${quoted(identity.nativeSocket)} (outside any pane)`,
  )
}

export const REQUEST_LINE_BYTES = 16384
/** A request's line, as `send` writes it. */
export const requestLine = (value: object) => Buffer.from(JSON.stringify(value) + '\n')

/** Writes one request line, refusing one that is too long for the server to read. */
export function send(socket: Duplex, value: object, limit = REQUEST_LINE_BYTES): Promise<void> {
  const payload = requestLine(value)
  if (payload.length > limit) throw new CanvasError('Canvas request is too long')
  return new Promise((resolve, reject) =>
    socket.write(payload, (error) => (error ? reject(error) : resolve())),
  )
}

/** The line that opens a command: its kind, and the pane it comes from, if it runs in one. */
export const commandHeader = (
  identity: TerminalIdentity | undefined,
  kind: string,
  fields: object,
) => ({
  version: 1,
  kind,
  paneId: identity?.pane ?? '',
  ...(identity ? { runtime: identity.runtime, nativeSocket: identity.nativeSocket } : {}),
  ...fields,
})

/** The most a reader holds before it pauses its socket. */
const HIGH_WATER = 1 << 20

/** Resolves once a stream can take more, or once it is gone and never will. */
export const writable = (stream: NodeJS.EventEmitter) =>
  new Promise<void>((resolve) => {
    const done = () => {
      stream.off('drain', done)
      stream.off('close', done)
      resolve()
    }
    stream.on('drain', done)
    stream.on('close', done)
  })

/** What a command reports for each way its answer can fail. */
const answerFailures = {
  timeout: 'Canvas did not answer in time',
  closed: 'Canvas connection closed',
  invalid: 'invalid Canvas response',
  tooLarge: 'Canvas response is too large',
}

/** Reads newline-delimited JSON objects from a socket, each within a deadline and a size. */
export class Lines {
  private buffered: Buffer = Buffer.alloc(0)
  private ended = false
  private failure?: Error
  private waiting?: () => void
  private readonly socket: Duplex
  private readonly maxLength: number

  constructor(socket: Duplex, maxLength = 32768) {
    this.socket = socket
    this.maxLength = maxLength
    socket.on('data', (chunk: Buffer) => {
      this.buffered = this.buffered.length ? Buffer.concat([this.buffered, chunk]) : chunk
      // A reader slower than the socket holds it back instead of buffering without end.
      if (this.buffered.length >= HIGH_WATER) socket.pause()
      this.waiting?.()
    })
    const end = () => {
      this.ended = true
      this.waiting?.()
    }
    socket.on('end', end)
    socket.on('close', end)
    socket.on('error', (error) => {
      this.failure = error
      this.waiting?.()
    })
  }
  private async wait(timeout?: number) {
    const { promise, resolve } = Promise.withResolvers<void>()
    this.waiting = resolve
    using _ = timeout === undefined ? undefined : setTimeout(resolve, timeout)
    await promise
    this.waiting = undefined
  }
  /** The next `size` raw bytes after the lines read so far, as they arrive. */
  async *bytes(size: number): AsyncGenerator<Buffer> {
    for (let remaining = size; remaining > 0;) {
      if (this.buffered.length) {
        const part = this.buffered.subarray(0, remaining)
        this.taken(part.length)
        remaining -= part.length
        yield part
        continue
      }
      if (this.failure || this.ended) throw new CanvasError('Canvas connection closed')
      await this.wait()
    }
  }
  private taken(length: number) {
    this.buffered = this.buffered.subarray(length)
    if (this.buffered.length < HIGH_WATER && this.socket.isPaused()) this.socket.resume()
  }
  /** Whether a complete line is ready now. */
  get ready() {
    return this.buffered.includes(10)
  }
  /** The next line as an object; `messages` names what the caller reports for each failure. */
  async next(timeoutMs: number, messages = answerFailures): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const end = this.buffered.indexOf(10)
      if (end >= 0) {
        if (end > this.maxLength) throw new CanvasError(messages.tooLarge)
        const line = this.buffered.subarray(0, end)
        this.taken(end + 1)
        let value: unknown
        try {
          value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line))
        } catch {
          throw new CanvasError(messages.invalid)
        }
        if (!value || typeof value !== 'object' || Array.isArray(value))
          throw new CanvasError(messages.invalid)
        return value as Record<string, unknown>
      }
      if (this.buffered.length > this.maxLength) throw new CanvasError(messages.tooLarge)
      if (this.failure || this.ended) throw new CanvasError(messages.closed)
      const wait = deadline - Date.now()
      if (wait <= 0) throw new CanvasError(messages.timeout)
      await this.wait(wait)
    }
  }
}
