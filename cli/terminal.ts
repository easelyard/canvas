// What every CLI command shares: its errors, the terminal it runs in and the Canvas bridge that serves it.
import { constants } from 'node:fs'
import { lstat, open, readdir, readlink, realpath } from 'node:fs/promises'
import { createConnection, type Socket } from 'node:net'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

/** How to run this CLI again: the same Node.js, loader flags and entry file. */
export const selfCommand = () => [process.execPath, ...process.execArgv, process.argv[1]!]

/** A failure the CLI reports as `canvas: <message>`; never server text or bridge details. */
export class CanvasError extends Error {}
/** A wrong invocation, reported with its command's usage and exit status 2. */
export class UsageError extends Error {}

export const BRIDGE_PERMISSION_DENIED = 'cannot access Canvas bridge: permission denied'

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

/** Which runtime's identity this process carries; `selected` comes from --runtime. */
export function identityRuntime(selected?: Runtime, env = process.env): Runtime {
  if (selected) return selected
  const core = carries('hc', env),
    tui = carries('herdr', env)
  if (core && tui)
    throw new CanvasError(
      'both Core and TUI identities are present; specify --runtime hc or --runtime herdr',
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
  const socket = env[socketKey] || '',
    pane = env[paneKey] || ''
  if (
    socket &&
    pane &&
    socket.startsWith('/') &&
    pane.length <= 256 &&
    !/[\x00-\x1f\x7f]/u.test(pane)
  )
    return { runtime, nativeSocket: await canonical(socket), pane }
  throw new CanvasError('run this command inside a connected herdr pane')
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
 * Where a command that works outside any pane (a daemon, a tmux-like session) reaches Canvas: the
 * pane it runs in when there is one; otherwise the runtime that serves this machine, by its own
 * socket. Canvas then knows the connection but not the terminal. Without --runtime both runtimes
 * are tried; the one with a live bridge is used, and two are ambiguous.
 */
export async function machineBridge(
  selected?: Runtime,
  env = process.env,
): Promise<{ identity: TerminalIdentity; bridge?: Bridge }> {
  if (carries('hc', env) || carries('herdr', env)) {
    const identity = await terminalIdentity(selected, env)
    return { identity, bridge: (await liveBridges(identity.nativeSocket, env))[0] }
  }
  // Both runtimes are looked for at once; the order of the answers stays herdr, then Core.
  const found = (
    await Promise.all(
      (selected ? [selected] : (['herdr', 'hc'] as const)).map(async (runtime) => {
        const identity = await runtimeIdentity(runtime, env).catch(() => undefined)
        return identity
          ? [{ identity, bridge: (await liveBridges(identity.nativeSocket, env))[0] }]
          : []
      }),
    )
  ).flat()
  const served = found.filter((item) => item.bridge)
  if (served.length > 1)
    throw new CanvasError('both herdr and Core serve this machine; specify --runtime herdr or hc')
  const chosen = served[0] ?? found[0]
  if (!chosen) throw new CanvasError('no herdr or Core runs on this machine')
  return chosen
}

/** A JSON string with everything outside printable ASCII escaped, so no control reaches a terminal. */
export const quoted = (value: string) =>
  JSON.stringify(value).replace(
    /[\u007f-\uffff]/gu,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  )

/** An error that names this terminal's identity, so a daemon caller can see what it passed. */
export function routingError(identity: TerminalIdentity, message: string): CanvasError {
  const [socketKey, paneKey] = names(identity.runtime)
  return new CanvasError(
    identity.pane
      ? `${message}\n  ${socketKey}=${quoted(identity.nativeSocket)} ${paneKey}=${quoted(identity.pane)}`
      : `${message}\n  socket=${quoted(identity.nativeSocket)} (outside any pane)`,
  )
}

/** One Canvas server's bridge to a native socket, as its registry record names it. */
export interface Bridge {
  version: 2
  nativeSocket: string
  socket: string
  secret: string
  /** The Node.js and CLI payload of the server that registered this bridge. */
  node: string
  payload: string
}

export const bridgeRegistry = (env = process.env) =>
  env.CANVAS_BRIDGE_REGISTRY_DIR || join(homedir(), '.local/state/canvas/bridges')

const owner = process.getuid?.()
const denied = (error: unknown) =>
  (error as NodeJS.ErrnoException)?.code === 'EACCES' ||
  (error as NodeJS.ErrnoException)?.code === 'EPERM'

function validBridge(value: unknown, nativeSocket: string): value is Bridge {
  const entry = value as Bridge
  return (
    !!entry &&
    typeof entry === 'object' &&
    entry.version === 2 &&
    typeof entry.nativeSocket === 'string' &&
    entry.nativeSocket.startsWith('/') &&
    typeof entry.socket === 'string' &&
    entry.socket.startsWith('/') &&
    !entry.socket.includes('\0') &&
    typeof entry.secret === 'string' &&
    entry.secret.length >= 16 &&
    entry.secret.length <= 256 &&
    [entry.node, entry.payload].every(
      (path) => typeof path === 'string' && path.startsWith('/') && !/[\x00-\x1f\x7f]/u.test(path),
    ) &&
    nativeSocket.length > 0
  )
}

/** Whether a Unix socket accepts a connection within half a second. */
export function listening(path: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const probe = createConnection(path)
    const done = (value: boolean) => {
      probe.destroy()
      resolve(value)
    }
    probe.setTimeout(500, () => done(false))
    probe.once('connect', () => done(true))
    probe.once('error', (error) => (denied(error) ? reject(error) : done(false)))
  })
}

/**
 * The live bridges registered for this native socket: private records only, newest first, one per
 * endpoint. More than one live bridge means two Canvas connections serve this terminal.
 */
export async function registryEntries(
  nativeSocket: string,
  env = process.env,
  probe = true,
): Promise<Bridge[]> {
  const directory = bridgeRegistry(env)
  try {
    try {
      const info = await lstat(directory)
      if (!info.isDirectory() || info.uid !== owner || (info.mode & 0o777) !== 0o700) return []
    } catch (error) {
      if (denied(error)) throw error
      return []
    }
    const entries: Array<{ mtime: number; bridge: Bridge }> = []
    for (const name of await readdir(directory)) {
      if (!name.endsWith('.json')) continue
      let file
      try {
        file = await open(
          join(directory, name),
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        )
        const info = await file.stat()
        if (
          !info.isFile() ||
          info.uid !== owner ||
          (info.mode & 0o777) !== 0o600 ||
          info.size > 16384
        )
          continue
        const value: unknown = JSON.parse(await file.readFile('utf8'))
        if (!validBridge(value, nativeSocket)) continue
        if ((await canonical(value.nativeSocket)) !== nativeSocket) continue
        const endpoint = await lstat(value.socket)
        if (!endpoint.isSocket() || endpoint.uid !== owner) continue
        entries.push({ mtime: info.mtimeMs, bridge: value })
      } catch (error) {
        if (denied(error)) throw error
      } finally {
        await file?.close()
      }
    }
    // Duplicate records for one endpoint can occur during credential rotation.
    entries.sort((a, b) => b.mtime - a.mtime)
    const seen = new Set<string>(),
      result: Bridge[] = []
    for (const { bridge } of entries) {
      if (seen.has(bridge.socket) || (probe && !(await listening(bridge.socket)))) continue
      seen.add(bridge.socket)
      result.push(bridge)
    }
    if (probe && result.length > 1)
      throw new CanvasError('multiple Canvas connections match this terminal')
    return result
  } catch (error) {
    if (denied(error)) throw new CanvasError(BRIDGE_PERMISSION_DENIED)
    throw error
  }
}

/** The one bridge serving this terminal, or the routing error `missing` describes. */
export async function terminalBridge(
  identity: TerminalIdentity,
  missing = 'no Canvas bridge for this herdr socket',
  env = process.env,
): Promise<Bridge> {
  const [bridge] = await liveBridges(identity.nativeSocket, env)
  if (!bridge) throw routingError(identity, missing)
  return bridge
}

/**
 * The live bridges of a terminal, read and probed once per process: the hand-off and the command
 * it leads to see the same answer, and its errors reach the command unchanged.
 */
const read = new Map<string, Promise<Bridge[]>>()
function liveBridges(nativeSocket: string, env = process.env) {
  const key = `${bridgeRegistry(env)}\0${nativeSocket}`
  let bridges = read.get(key)
  if (!bridges) read.set(key, (bridges = registryEntries(nativeSocket, env)))
  return bridges
}

/**
 * Each Canvas server deploys its own CLI; the one whose server serves this terminal runs the
 * whole command. Any other `canvas` replaces itself with that payload before doing anything.
 * Without a usable bridge there is nothing to hand to, and this CLI reports the problem itself.
 */
export async function handOff(runtime?: Runtime, outsidePane = false) {
  let bridge: Bridge | undefined
  try {
    // Only the one live bridge names the CLI: a dead server's leftover record never does, and
    // with none or several this CLI runs the command, which reports why.
    if (outsidePane) bridge = (await machineBridge(runtime)).bridge
    else bridge = (await liveBridges((await terminalIdentity(runtime)).nativeSocket))[0]
  } catch {
    return
  }
  if (!bridge) return
  const own = await realpath(process.argv[1]!).catch(() => process.argv[1]!)
  const theirs = await realpath(bridge.payload).catch(() => undefined)
  if (!theirs || theirs === own) return
  // A Node.js that has gone (an uninstalled version) leaves the command to this CLI.
  const node = await lstat(bridge.node).catch(() => undefined)
  if (!node?.isFile()) return
  try {
    process.execve!(bridge.node, [bridge.node, theirs, ...process.argv.slice(2)], process.env)
  } catch {
    /* This CLI runs the command itself. */
  }
}

/** Connects to a bridge; its secret goes in the first request line. */
export function connectBridge(bridge: Bridge, timeoutMs = 30_000): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(bridge.socket)
    socket.setTimeout(timeoutMs, () => socket.destroy(new CanvasError('Canvas bridge timed out')))
    socket.once('connect', () => {
      socket.removeAllListeners('error')
      socket.setTimeout(0)
      resolve(socket)
    })
    socket.once('error', (error) =>
      reject(denied(error) ? new CanvasError(BRIDGE_PERMISSION_DENIED) : error),
    )
  })
}

/** The longest request line a Canvas bridge reads. */
export const BRIDGE_LINE_BYTES = 16384
/** A request's line, as `send` writes it. */
export const requestLine = (value: object) => Buffer.from(JSON.stringify(value) + '\n')

/** Writes one request line, refusing one that is too long for the bridge to read. */
export function send(socket: Socket, value: object, limit = BRIDGE_LINE_BYTES): Promise<void> {
  const payload = requestLine(value)
  if (payload.length > limit) throw new CanvasError('Canvas request is too long')
  return new Promise((resolve, reject) =>
    socket.write(payload, (error) => (error ? reject(error) : resolve())),
  )
}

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

/** Reads newline-delimited JSON objects from a socket, each within a deadline and a size. */
export class Lines {
  private buffered: Buffer = Buffer.alloc(0)
  private ended = false
  private failure?: Error
  private waiting?: () => void
  constructor(
    private readonly socket: Socket,
    private readonly maxLength = 32768,
  ) {
    socket.on('data', (chunk: Buffer) => {
      this.buffered = this.buffered.length ? Buffer.concat([this.buffered, chunk]) : chunk
      // A reader slower than the socket holds it back instead of buffering without end.
      if (this.buffered.length >= HIGH_WATER) socket.pause()
      this.waiting?.()
    })
    socket.on('end', () => {
      this.ended = true
      this.waiting?.()
    })
    socket.on('close', () => {
      this.ended = true
      this.waiting?.()
    })
    socket.on('error', (error) => {
      this.failure = error
      this.waiting?.()
    })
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
      await new Promise<void>((resolve) => {
        this.waiting = () => {
          this.waiting = undefined
          resolve()
        }
      })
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
  async next(
    timeoutMs: number,
    messages: { timeout: string; closed: string; invalid: string; tooLarge: string },
  ): Promise<Record<string, unknown>> {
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
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, wait)
        this.waiting = () => {
          clearTimeout(timer)
          this.waiting = undefined
          resolve()
        }
      })
    }
  }
}
