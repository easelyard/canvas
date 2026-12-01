// `canvas capture` and `canvas preview`: run a loopback web app and show it in this terminal's card.
import { spawn, type ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { request } from 'node:http'
import { createConnection, createServer } from 'node:net'
import { constants as os } from 'node:os'
import { basename, dirname, relative, sep } from 'node:path'
import {
  CanvasError,
  connectBridge,
  Lines,
  selfCommand,
  send,
  settingRefusal,
  terminalBridge,
  terminalIdentity,
  UsageError,
  type Runtime,
  type TerminalIdentity,
} from './terminal.ts'
import { rejectedResponse } from './open.ts'
import { quoteSegment } from './static-server.ts'

export interface CaptureOptions {
  command: string[]
  shell?: string
  port?: number
  title?: string
  bootstrapFile?: string
  ready: 'http' | 'tcp'
  probe?: string
  probeCommand?: string
  env: string[]
  timeout: number
  runtime?: Runtime
}

const reasons: Record<string, string> = {
  'capture-unavailable': 'capture is not enabled on this Canvas server',
  'capture-address-unavailable':
    'the connected browser did not provide a capture API address; reload Canvas and reconnect this terminal',
  'capture-invalid-request':
    'capture request is invalid; update the Canvas CLI and server together',
  'capture-limit': '32 captured applications are already active; stop one before starting another',
  'capture-already-active':
    'this window already has a captured application; stop it before starting another',
  'capture-stopping': 'the Canvas server is stopping; reconnect after it restarts and retry',
  'capture-sign-in': 'the Canvas session has expired; sign in again and reconnect this terminal',
  'capture-connection-changed':
    'the Canvas connection changed; reconnect this terminal before capturing',
  'capture-expired':
    'the capture session ended before the application was ready; reconnect this terminal and retry',
  'capture-bootstrap-invalid':
    'the bootstrap URL must address this captured loopback port or its Canvas public URL',
  'capture-forward-unavailable':
    "Canvas could not establish forwarding to this connection's loopback service; check the connection and application port",
}

/** Only known reason codes become diagnostics; bridge text and URLs are never printed. */
function captureRejected(
  identity: TerminalIdentity,
  response: Record<string, unknown>,
  stage: string,
) {
  const reason = response.reason
  if (reason === 'not-attached' || reason === 'pane-unavailable' || settingRefusal(response))
    return rejectedResponse(identity, response, false)
  return new CanvasError(
    (typeof reason === 'string' && reasons[reason]) || `Canvas rejected capture ${stage}`,
  )
}

const lineMessages = {
  timeout: 'capture bridge timed out',
  closed: 'capture bridge closed',
  invalid: 'invalid capture response',
  tooLarge: 'capture response is too large',
}

export function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    const done = (value: boolean) => {
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(150, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

function availablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u

/** Expands named variables only; never invokes a shell or evaluates syntax. */
export function expand(value: string, environment: NodeJS.ProcessEnv): string {
  return value.replace(/\$\$|\$\{([^}]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/gu, (match, braced, bare) => {
    if (match === '$$') return '$'
    const name: string = braced ?? bare
    if (!NAME.test(name))
      throw new CanvasError('only $NAME and ${NAME} placeholders are supported in --env values')
    if (!(name in environment))
      throw new CanvasError('undefined child environment variable: ' + name)
    return environment[name]!
  })
}

function probeHttp(port: number, path: string, publicUrl: URL, deadline: number) {
  return new Promise<number | undefined>((resolve) => {
    const call = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'GET',
        timeout: Math.max(10, Math.min(350, deadline - Date.now())),
        headers: {
          Host: publicUrl.host,
          'X-Forwarded-Prefix': publicUrl.pathname.replace(/\/+$/u, ''),
          Connection: 'close',
        },
      },
      (response) => {
        response.resume()
        resolve(response.statusCode)
      },
    )
    call.once('timeout', () => call.destroy())
    call.once('error', () => resolve(undefined))
    call.end()
  })
}

/** A probe is temporary, including any children of its explicit shell. */
function probeCommand(
  command: string,
  environment: NodeJS.ProcessEnv,
  port: number,
  deadline: number,
) {
  return new Promise<boolean>((resolve, reject) => {
    const probe = spawn('/bin/sh', ['-c', command], {
      env: { ...environment, PORT: String(port), CANVAS_CAPTURE_PORT: String(port) },
      stdio: 'ignore',
      detached: true,
    })
    let ready = false
    const timer = setTimeout(stop, Math.max(10, Math.min(1000, deadline - Date.now())))
    function stop() {
      try {
        process.kill(-probe.pid!, 'SIGKILL')
      } catch {
        /* Already gone. */
      }
    }
    const reaped = setTimeout(() => reject(new CanvasError('readiness probe did not stop')), 2000)
    reaped.unref()
    probe.once('error', () => {
      clearTimeout(timer)
      clearTimeout(reaped)
      resolve(false)
    })
    probe.once('exit', (code) => {
      ready = code === 0
      clearTimeout(timer)
      stop()
      clearTimeout(reaped)
      resolve(ready)
    })
  })
}

/** A private auth/bootstrap file's launch URL; `false` while the app has not written it yet. */
async function bootstrapUrl(
  filename: string | undefined,
  publicUrl: string,
  port: number,
): Promise<string | false | undefined> {
  if (!filename) return
  let file
  try {
    file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  let value: unknown
  try {
    const info = await file.stat()
    if (!info.isFile() || info.uid !== process.getuid?.() || info.mode & 0o077 || info.size > 32768)
      throw new CanvasError(
        'capture bootstrap file must be a private regular file owned by this account',
      )
    try {
      value = JSON.parse(await file.readFile('utf8'))
    } catch {
      return false
    }
  } finally {
    await file.close()
  }
  const url =
    value && typeof value === 'object' ? (value as { launchUrl?: unknown }).launchUrl : undefined
  if (typeof url !== 'string' || Buffer.byteLength(url) > 16384 || /[\x00-\x20\x7f]/u.test(url))
    throw new CanvasError('invalid application bootstrap URL')
  try {
    const parsed = new URL(url),
      published = new URL(publicUrl)
    const isPublic =
      parsed.origin === published.origin && parsed.pathname.startsWith(published.pathname)
    const isLoopback =
      parsed.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(parsed.hostname) &&
      Number(parsed.port || 80) === port
    if (parsed.username || parsed.password || !(isPublic || isLoopback)) throw new Error()
  } catch {
    throw new CanvasError('application bootstrap URL does not match this capture')
  }
  return url
}

const groupAlive = (pid: number) => {
  try {
    process.kill(-pid, 0)
    return true
  } catch {
    return false
  }
}

/** The process group, not the launcher PID, owns wrapper descendants. */
async function terminate(child: ChildProcess & { terminated?: boolean }) {
  if (child.terminated || child.pid === undefined) return
  child.terminated = true
  const pid = child.pid
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    return
  }
  const deadline = Date.now() + 5000
  while (groupAlive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
  if (groupAlive(pid))
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      /* Already gone. */
    }
}

/** What capture runs: an explicit command, or `--shell`'s script under /bin/sh. */
export function captureCommand(options: Pick<CaptureOptions, 'command' | 'shell'>) {
  let command = options.command[0] === '--' ? options.command.slice(1) : options.command
  if (options.shell !== undefined) {
    if (command.length || !options.shell.trim())
      throw new UsageError('--shell requires a script and cannot be combined with a command')
    command = ['/bin/sh', '-c', options.shell]
  }
  if (!command.length) throw new UsageError('a command is required')
  return command
}

export async function captureApplication(
  options: CaptureOptions,
  launchPath?: string,
): Promise<number> {
  const command = captureCommand(options)
  if (
    (options.port !== undefined && !(options.port >= 1 && options.port <= 65535)) ||
    !(options.timeout > 0 && options.timeout <= 600)
  )
    throw new UsageError('port must be 1–65535 and timeout must be 0–600 seconds')
  if (options.probe && (!options.probe.startsWith('/') || /[\x00-\x20\x7f]/u.test(options.probe)))
    throw new UsageError('--probe requires an HTTP path without whitespace, e.g. /health')
  if (
    (options.ready === 'tcp' &&
      (options.probe !== undefined || options.probeCommand !== undefined)) ||
    (options.probe !== undefined && options.probeCommand !== undefined)
  )
    throw new UsageError('choose one of --ready tcp, --probe or --probe-command')
  const overrides = options.env.map((value) => {
    const at = value.indexOf('=')
    const name = value.slice(0, at)
    if (at < 0 || !NAME.test(name)) throw new UsageError('--env requires NAME=VALUE')
    return [name, value.slice(at + 1)] as const
  })
  if (options.port !== undefined && (await portOpen(options.port)))
    throw new CanvasError('capture port is already in use; the command was not started')
  const port = options.port ?? (await availablePort())

  const identity = await terminalIdentity(options.runtime)
  const bridge = await terminalBridge(identity, 'no Canvas bridge for this terminal')
  let child: (ChildProcess & { terminated?: boolean }) | undefined
  let requested: NodeJS.Signals | undefined
  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP']
  const interrupted = (name: NodeJS.Signals) => {
    requested = name
    if (child?.pid !== undefined && child.exitCode === null)
      try {
        process.kill(-child.pid, name)
      } catch {
        /* Already gone. */
      }
  }
  for (const name of signals) process.on(name, interrupted)
  const signalled = () => 128 + signalNumber(requested!)
  const connection = await connectBridge(bridge)
  const lines = new Lines(connection)
  let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined
  try {
    await send(connection, {
      version: 1,
      secret: bridge.secret,
      nativeSocket: identity.nativeSocket,
      paneId: identity.pane,
      kind: 'capture',
      port,
      title: (options.title || basename(command[0]!)).slice(0, 120),
      ...(launchPath !== undefined ? { preview: 'static' } : {}),
    })
    let response = await lines.next(30_000, lineMessages)
    const publicUrl = response.publicUrl
    if (response.ok !== true || response.state !== 'prepared' || typeof publicUrl !== 'string')
      throw captureRejected(identity, response, 'preparation')
    let published: URL
    try {
      published = new URL(publicUrl)
      if (
        !['http:', 'https:'].includes(published.protocol) ||
        !published.host ||
        published.username ||
        published.password
      )
        throw new Error()
    } catch {
      throw new CanvasError('invalid capture public URL')
    }
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      CANVAS_CAPTURE_PUBLIC_URL: publicUrl,
      CANVAS_CAPTURE_HOST: published.host,
      PORT: String(port),
      CANVAS_CAPTURE_PORT: String(port),
    }
    for (const [name, value] of overrides) environment[name] = expand(value, environment)
    if (environment.PORT !== String(port) || environment.CANVAS_CAPTURE_PORT !== String(port))
      throw new CanvasError('use --port to change the capture port')
    if (requested) return signalled()
    const started = spawn(command[0]!, command.slice(1), {
      env: environment,
      stdio: 'inherit',
      detached: true,
    })
    await new Promise<void>((resolve, reject) => {
      started.once('spawn', resolve)
      started.once('error', () => reject(new CanvasError('capture failed')))
    })
    child = started
    started.once('exit', (code, signal) => (exit = { code, signal }))
    /** The bridge has a message, or closed: either way the next read decides. */
    const heard = () => lines.ready || connectionClosed(connection)
    const deadline = Date.now() + options.timeout * 1000
    let ready: string | false | undefined = false
    while (!exit && !requested) {
      if (heard()) {
        const value = await lines.next(1000, lineMessages)
        if (value.action === 'stop') {
          await terminate(started)
          return 0
        }
        throw captureRejected(identity, value, 'startup')
      }
      let up: boolean
      if (options.probeCommand)
        up = await probeCommand(options.probeCommand, environment, port, deadline)
      else if (options.ready === 'tcp') up = await portOpen(port)
      else {
        const status = await probeHttp(port, options.probe || '/', published, deadline)
        up =
          status !== undefined &&
          (launchPath !== undefined
            ? status >= 200 && status < 400
            : options.probe
              ? status >= 200 && status < 300
              : status >= 200 && status < 500)
      }
      if (up && Date.now() < deadline) {
        ready =
          launchPath !== undefined
            ? publicUrl.replace(/\/+$/u, '') + launchPath
            : await bootstrapUrl(options.bootstrapFile, publicUrl, port)
        if (ready !== false) break
      }
      if (Date.now() >= deadline)
        throw new CanvasError(
          'command did not become ready on PORT before the startup deadline; use PORT or specify --port',
        )
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (exit || requested) return requested ? signalled() : exitStatus(exit!)
    await send(connection, { action: 'ready', ...(ready ? { bootstrapUrl: ready } : {}) }, 32768)
    response = await lines.next(30_000, lineMessages)
    if (response.ok !== true || response.state !== 'ready')
      throw captureRejected(identity, response, 'display')
    process.stderr.write(
      'canvas: Web view ready; return to this terminal without stopping, or stop the captured command.\n',
    )
    while (!exit && !requested) {
      if (heard()) {
        response = await lines.next(1000, lineMessages)
        if (response.action === 'stop') {
          await terminate(started)
          return 0
        }
        throw captureRejected(identity, response, 'continuation')
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    return requested ? signalled() : exitStatus(exit!)
  } finally {
    for (const name of signals) process.off(name, interrupted)
    if (child) await terminate(child)
    connection.destroy()
  }
}

const connectionClosed = (socket: { readableEnded: boolean; destroyed: boolean }) =>
  socket.readableEnded || socket.destroyed

const signalNumber = (name: NodeJS.Signals) => os.signals[name] ?? 0
const exitStatus = ({ code, signal }: { code: number | null; signal: NodeJS.Signals | null }) =>
  code ?? 128 + (signal ? signalNumber(signal) : 0)

/** `canvas preview` and `canvas open --preview`: serve a site through capture. */
export async function previewApplication(
  path: string,
  options: { preview: 'directory' | 'file'; previewRoot?: string; runtime?: Runtime },
) {
  if (/^https?:\/\//iu.test(path))
    throw new UsageError('preview requires a local directory or file, not a URL')
  let target: string
  try {
    target = await realpath(path)
  } catch {
    throw new CanvasError('preview path does not exist or cannot be read')
  }
  const info = await stat(target)
  let root: string, launchPath: string
  if (info.isDirectory()) [root, launchPath] = [target, '/']
  else if (options.preview === 'file' && info.isFile())
    [root, launchPath] = [dirname(target), '/' + quoteSegment(basename(target))]
  else throw new UsageError('preview requires a directory; use canvas open --preview for a file')
  if (options.previewRoot) {
    let rel: string
    try {
      root = await realpath(options.previewRoot)
      if (!(await stat(root)).isDirectory()) throw new Error()
      rel = relative(root, target)
      if (rel === '..' || rel.startsWith('..' + sep) || rel.startsWith(sep)) throw new Error()
    } catch {
      throw new CanvasError('preview path must be inside the selected preview root')
    }
    launchPath = '/' + rel.split(sep).map(quoteSegment).join('/')
    if (info.isDirectory()) launchPath = rel === '' ? '/' : launchPath + '/'
  }
  return captureApplication(
    {
      command: [...selfCommand(), 'internal', 'serve-preview', root],
      ready: 'http',
      probe: launchPath,
      env: [],
      timeout: 120,
      title: basename(target) || target,
      runtime: options.runtime,
    },
    launchPath,
  )
}
