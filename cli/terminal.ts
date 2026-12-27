// What every CLI command shares: the terminal it runs in, and its lines to and from Canvas.
import { constants } from 'node:fs'
import { open, readlink, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { Duplex } from 'node:stream'
import { parseId } from '../shared/ids.ts'
import { herdrEndpoint, isNamedPipe, isSocketPath } from '../shared/socket-path.ts'
import { writable } from '../shared/stream.ts'
import { CanvasError } from './errors.ts'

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

/** The variable that names the terminal every command uses, before the pane it runs in. */
const terminalVariable = 'CANVAS_TERMINAL'

/** How a command is told where it comes from; without either, its environment says. */
export interface OriginOptions {
  terminal?: string
  originRuntime?: Runtime
}

/** The pane a command runs in, as its environment names it. */
export interface PaneIdentity {
  runtime: Runtime
  nativeSocket: string
  /** Empty when the process runs outside any pane (a daemon, a tmux-like session). */
  pane: string
}
/** A terminal named by its Canvas ID, for a command whose environment names another or none. */
export interface NamedTerminal {
  terminalId: string
  from: '--terminal' | typeof terminalVariable
}
export type TerminalIdentity = PaneIdentity | NamedTerminal

/** What named a terminal: the option or variables it was read from. */
export const identitySources = (identity: TerminalIdentity): readonly string[] =>
  'terminalId' in identity ? [identity.from] : names(identity.runtime)

function namedTerminal(flag: string | undefined, env: NodeJS.ProcessEnv) {
  const from = flag === undefined ? terminalVariable : '--terminal'
  const value = flag ?? env[terminalVariable]
  if (flag === undefined && !value) return
  const terminalId = parseId('terminal', value!)
  if (!terminalId)
    throw new CanvasError(`\`${from}\` is not a terminal ID. IDs look like \`cvt_x5q2m8r4k7ab\`.`)
  return { terminalId, from } satisfies NamedTerminal
}

export const noTerminal =
  "No terminal found. Pass `--terminal ID`; the user can copy it from the terminal's menu."

/** The native socket and pane this command runs in, from this process's own environment. */
export async function paneIdentity(selected?: Runtime, env = process.env): Promise<PaneIdentity> {
  if (!selected && carries('hc', env) && carries('herdr', env))
    throw new CanvasError(
      'Both herdr and Core are set. Choose with `--origin-runtime`, or pass `--terminal ID`.',
    )
  const runtime = selected ?? (carries('hc', env) ? 'hc' : 'herdr')
  const [socketKey, paneKey] = names(runtime)
  const [raw, pane] = [env[socketKey], env[paneKey]]
  if (!raw && !pane) throw new CanvasError(noTerminal)
  if (!raw || !pane)
    throw new CanvasError(
      `\`${raw ? socketKey : paneKey}\` is set but \`${raw ? paneKey : socketKey}\` is not. Pass both, or \`--terminal ID\`.`,
    )
  const socket = runtime === 'herdr' ? herdrEndpoint(raw) : raw
  const invalid = !isSocketPath(socket)
    ? socketKey
    : pane.length > 256 || /[\x00-\x1f\x7f]/u.test(pane)
      ? paneKey
      : undefined
  if (invalid)
    throw new CanvasError(`\`${invalid}\` is not valid. Correct it, or pass \`--terminal ID\`.`)
  return { runtime, nativeSocket: await canonical(socket), pane }
}

/** The terminal a command uses: the one it was told, else the pane it runs in. */
export const terminalIdentity = async (
  { terminal, originRuntime }: OriginOptions = {},
  env = process.env,
): Promise<TerminalIdentity> =>
  namedTerminal(terminal, env) ?? (await paneIdentity(originRuntime, env))

/** Where a runtime listens on this machine, found as Canvas finds it; it throws when none does. */
const runningSocket = async (runtime: Runtime, env: NodeJS.ProcessEnv) =>
  runtime === 'hc'
    ? (await import('../server/core/endpoint.ts')).localCoreSocket({}, env)
    : (await (await import('../server/herdr/api.ts')).localHerdrSockets({}, env)).api

/**
 * The terminal a command uses, or outside any the first runtime this machine runs. Assets and
 * automation outside a pane belong to the connection alone; the runtime only says where they are.
 */
export async function machineIdentity(
  { terminal, originRuntime }: OriginOptions = {},
  env = process.env,
): Promise<TerminalIdentity | undefined> {
  const named = namedTerminal(terminal, env)
  if (named) return named
  if (carries('hc', env) || carries('herdr', env)) return paneIdentity(originRuntime, env)
  for (const runtime of originRuntime ? [originRuntime] : (['herdr', 'hc'] as const)) {
    const nativeSocket = await runningSocket(runtime, env).catch(() => undefined)
    if (nativeSocket) return { runtime, nativeSocket, pane: '' }
  }
}

/** Every UTF-16 unit of a character as a JSON escape, so an astral one keeps both halves. */
const escape = (c: string) =>
  c
    .split('')
    .map((unit) => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0'))
    .join('')
/** A word from a program or a runtime, with every control or format character escaped. */
export const word = (value: unknown) =>
  String(value).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, escape)
/** JSON whose strings carry no control or format character a terminal could act on. */
export const json = (value: unknown) =>
  JSON.stringify(value).replace(/[\u007f-\u009f\p{Cf}\u2028\u2029]/gu, escape)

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

/** The line that opens a command: its kind, and the terminal or pane it comes from, if any. */
export const commandHeader = (
  identity: TerminalIdentity | undefined,
  kind: string,
  fields: object,
) => ({
  version: 1,
  kind,
  ...(!identity
    ? {}
    : 'terminalId' in identity
      ? { terminalId: identity.terminalId }
      : { runtime: identity.runtime, nativeSocket: identity.nativeSocket, paneId: identity.pane }),
  ...fields,
})

/** The most a reader holds before it pauses its socket. */
const HIGH_WATER = 1 << 20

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

export interface OutgoingFile {
  /** Where to read it on this machine. */
  path: string
  /** How the caller named it, for messages. */
  label: string
  size: number
}

/** Send exactly the bytes announced in the command header, respecting socket backpressure. */
export async function sendFile(
  socket: Duplex,
  { path: source, label, size }: OutgoingFile,
  reply?: { lines: Lines; read: () => Promise<unknown> },
) {
  const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => {
    throw new CanvasError(`cannot read ${json(label)}`)
  })
  await using opened = handle
  let sent = 0
  for await (const chunk of opened.createReadStream({
    autoClose: false,
  }) as AsyncIterable<Buffer>) {
    sent += chunk.length
    if (sent > size) throw new CanvasError(`${word(label)} changed while it was sent`)
    if (!socket.write(chunk) && !socket.destroyed) await writable(socket)
    if (socket.destroyed) {
      // A refusal that reached us before the socket closed is the real reason it stopped.
      if (reply?.lines.ready) await reply.read()
      throw new CanvasError('Canvas connection closed')
    }
  }
  if (sent !== size) throw new CanvasError(`${word(label)} changed while it was sent`)
}
