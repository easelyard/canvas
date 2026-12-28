// `canvas capture` and `canvas preview`: run a loopback web app and show it in this terminal's card.
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { constants } from 'node:fs'
import { open, realpath, stat, type FileHandle } from 'node:fs/promises'
import { request } from 'node:http'
import { createConnection, createServer } from 'node:net'
import { constants as os } from 'node:os'
import { basename, dirname, sep } from 'node:path'
import type { Duplex } from 'node:stream'
import { execa } from 'execa'
import { commandConnection } from './connect.ts'
import { CanvasError, UsageError } from './errors.ts'
import {
  commandHeader,
  json,
  Lines,
  send,
  terminalIdentity,
  type OriginOptions,
  type TerminalIdentity,
} from './terminal.ts'
import { owned, sealed } from './internal/ownership.ts'
import { within } from './paths.ts'
import { refusalMessage } from './refusals.ts'
import { quoteSegment } from './static-server.ts'

interface CaptureOptions extends OriginOptions {
  command: string[]
  port?: number
  title?: string
  bootstrapFile?: string
  ready: 'http' | 'tcp'
  probe?: string
  env: string[]
  timeout: number
}

const reasons: Record<string, string> = {
  'capture-address-unavailable':
    'the connected browser did not provide a capture API address; reload Canvas and reconnect this terminal',
  'capture-invalid-request':
    'capture request is invalid; update the Canvas CLI and server together',
  'capture-stopping': 'the Canvas server is stopping; reconnect after it restarts and retry',
  'capture-sign-in': 'the Canvas session has expired; sign in again and reconnect this terminal',
  'capture-connection-changed':
    'the Canvas connection changed; reconnect this terminal before capturing',
  'capture-expired':
    'the capture session ended before the application was ready; reconnect this terminal and retry',
  'capture-bootstrap-invalid':
    'the bootstrap URL must address this captured loopback port or its Canvas public URL',
}

/** Why a capture is refused, by known reasons alone: server text and URLs are never printed. */
export const captureMessage = (
  identity: TerminalIdentity | undefined,
  { reason, ...details }: Record<string, unknown>,
) =>
  reason === 'capture-already-active'
    ? `This terminal is in use by ${json(String(details.title))}. Stop that app first, or use another terminal.`
    : (refusalMessage(identity, { reason, ...details }) ?? reasons[String(reason)])

const captureRejected = (
  identity: TerminalIdentity,
  response: Record<string, unknown>,
  stage: string,
) => new CanvasError(captureMessage(identity, response) ?? `Canvas rejected capture ${stage}`)

const lineMessages = {
  timeout: 'capture stream timed out',
  closed: 'capture stream closed',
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

async function availablePort() {
  await using server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as { port: number }).port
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

async function openBootstrap(filename: string): Promise<FileHandle | false> {
  try {
    return await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

function bootstrapMatches(url: string, publicUrl: string, port: number) {
  try {
    const parsed = new URL(url),
      published = new URL(publicUrl)
    const isPublic =
      parsed.origin === published.origin && parsed.pathname.startsWith(published.pathname)
    const isLoopback =
      parsed.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(parsed.hostname) &&
      Number(parsed.port || 80) === port
    return !parsed.username && !parsed.password && (isPublic || isLoopback)
  } catch {
    return false
  }
}

function bootstrapLaunchUrl(value: unknown, publicUrl: string, port: number) {
  const url =
    value && typeof value === 'object' ? (value as { launchUrl?: unknown }).launchUrl : undefined
  if (typeof url !== 'string' || Buffer.byteLength(url) > 16384 || /[\x00-\x20\x7f]/u.test(url))
    throw new CanvasError('invalid application bootstrap URL')
  if (!bootstrapMatches(url, publicUrl, port))
    throw new CanvasError('application bootstrap URL does not match this capture')
  return url
}

/** A private auth/bootstrap file's launch URL; `false` while the app has not written it yet. */
async function bootstrapUrl(
  filename: string | undefined,
  publicUrl: string,
  port: number,
): Promise<string | false | undefined> {
  if (!filename) return
  const file = await openBootstrap(filename)
  if (file === false) return false
  try {
    const info = await file.stat()
    if (!info.isFile() || !owned(info) || !sealed(info, 0o077) || info.size > 32768)
      throw new CanvasError(
        'capture bootstrap file must be a private regular file owned by this account',
      )
    let value: unknown
    try {
      value = JSON.parse(await file.readFile('utf8'))
    } catch {
      return false
    }
    return bootstrapLaunchUrl(value, publicUrl, port)
  } finally {
    await file.close()
  }
}

const startApplication = ([file, ...args]: string[], env: NodeJS.ProcessEnv) =>
  execa(file!, args, { env, stdio: 'inherit', killDescendants: true, reject: false })

/**
 * Ends everything the command started; on POSIX even after the command itself has exited. A command
 * that runs as another user cannot be signalled, and ends by itself.
 */
async function terminate(application: ReturnType<typeof startApplication>) {
  if (!application.kill()) return
  const deadline = Date.now() + 5000
  while (application.kill(0) && Date.now() < deadline) await sleep(50)
  application.kill('SIGKILL')
}

function parseEnv(env: string[]) {
  return env.map((value) => {
    const at = value.indexOf('=')
    const name = value.slice(0, at)
    if (at < 0 || !NAME.test(name)) throw new UsageError('--env requires NAME=VALUE')
    return [name, value.slice(at + 1)] as const
  })
}

function validateCapture(options: CaptureOptions) {
  if (
    (options.port !== undefined && !(options.port >= 1 && options.port <= 65535)) ||
    !(options.timeout > 0 && options.timeout <= 600)
  )
    throw new UsageError('port must be 1–65535 and timeout must be 0–600 seconds')
  if (options.probe && (!options.probe.startsWith('/') || /[\x00-\x20\x7f]/u.test(options.probe)))
    throw new UsageError('--probe requires an HTTP path without whitespace, e.g. /health')
  if (options.ready === 'tcp' && options.probe !== undefined)
    throw new UsageError('choose one of --ready tcp and --probe')
  return parseEnv(options.env)
}

async function capturePort(options: CaptureOptions) {
  if (options.port !== undefined && (await portOpen(options.port)))
    throw new CanvasError('capture port is already in use; the command was not started')
  return options.port ?? (await availablePort())
}

function parsePublicUrl(publicUrl: string) {
  try {
    const published = new URL(publicUrl)
    if (
      !['http:', 'https:'].includes(published.protocol) ||
      !published.host ||
      published.username ||
      published.password
    )
      throw new Error()
    return published
  } catch {
    throw new CanvasError('invalid capture public URL')
  }
}

function captureEnvironment(
  publicUrl: string,
  published: URL,
  port: number,
  overrides: ReadonlyArray<readonly [string, string]>,
) {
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
  return environment
}

interface Session {
  identity: TerminalIdentity
  connection: Duplex
  lines: Lines
  options: CaptureOptions
  launchPath?: string
  port: number
  publicUrl: string
  published: URL
  application?: ReturnType<typeof startApplication>
  requested?: NodeJS.Signals
  exit?: Awaited<ReturnType<typeof startApplication>>
  /** The stream has a message, or closed: either way the next read decides. */
  heard(): boolean
}

async function prepareCapture(session: Omit<Session, 'publicUrl' | 'published'>) {
  const { connection, lines, identity, options, port, launchPath } = session
  await send(
    connection,
    commandHeader(identity, 'capture', {
      port,
      title: (options.title || basename(options.command[0]!)).slice(0, 120),
      ...(launchPath !== undefined ? { preview: 'static' } : {}),
    }),
  )
  const response = await lines.next(30_000, lineMessages)
  const publicUrl = response.publicUrl
  if (response.ok !== true || response.state !== 'prepared' || typeof publicUrl !== 'string')
    throw captureRejected(identity, response, 'preparation')
  return { ...session, publicUrl, published: parsePublicUrl(publicUrl) }
}

async function serverUp(session: Session, published: URL, deadline: number): Promise<boolean> {
  const { options, port, launchPath } = session
  if (options.ready === 'tcp') return portOpen(port)
  const status = await probeHttp(port, options.probe || '/', published, deadline)
  if (status === undefined) return false
  if (launchPath !== undefined) return status >= 200 && status < 400
  return options.probe ? status >= 200 && status < 300 : status >= 200 && status < 500
}

function resolveReady({ launchPath, publicUrl, options, port }: Session) {
  return launchPath !== undefined
    ? Promise.resolve(publicUrl.replace(/\/+$/u, '') + launchPath)
    : bootstrapUrl(options.bootstrapFile, publicUrl, port)
}

type Startup =
  { kind: 'stop' } | { kind: 'exit'; status: number } | { kind: 'ready'; bootstrap?: string }

async function awaitStartup(session: Session, deadline: number): Promise<Startup> {
  while (!session.exit && !session.requested) {
    if (session.heard()) {
      const value = await session.lines.next(1000, lineMessages)
      if (value.action === 'stop') return { kind: 'stop' }
      throw captureRejected(session.identity, value, 'startup')
    }
    if ((await serverUp(session, session.published, deadline)) && Date.now() < deadline) {
      const ready = await resolveReady(session)
      if (ready !== false) return { kind: 'ready', bootstrap: ready }
    }
    if (Date.now() >= deadline)
      throw new CanvasError(
        'command did not become ready on PORT before the startup deadline; use PORT or specify --port',
      )
    await sleep(100)
  }
  return {
    kind: 'exit',
    status: session.requested ? signalled(session.requested) : exitStatus(session.exit!),
  }
}

async function awaitDisplay(session: Session, bootstrap: string | undefined) {
  await send(
    session.connection,
    { action: 'ready', ...(bootstrap ? { bootstrapUrl: bootstrap } : {}) },
    32768,
  )
  const response = await session.lines.next(30_000, lineMessages)
  if (response.ok !== true || response.state !== 'ready')
    throw captureRejected(session.identity, response, 'display')
  process.stderr.write(
    'canvas: Web view ready; return to this terminal without stopping, or stop the captured command.\n',
  )
}

async function awaitContinuation(session: Session): Promise<number | 'stop'> {
  while (!session.exit && !session.requested) {
    if (session.heard()) {
      const response = await session.lines.next(1000, lineMessages)
      if (response.action === 'stop') return 'stop'
      throw captureRejected(session.identity, response, 'continuation')
    }
    await sleep(200)
  }
  return session.requested ? signalled(session.requested) : exitStatus(session.exit!)
}

export async function captureApplication(
  options: CaptureOptions,
  launchPath?: string,
): Promise<number> {
  const { command } = options
  const overrides = validateCapture(options)
  const port = await capturePort(options)
  const identity = await terminalIdentity(options)
  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP']
  const connection = await commandConnection()
  const lines = new Lines(connection)
  let application: ReturnType<typeof startApplication> | undefined
  let session: Session | undefined
  const interrupted = (name: NodeJS.Signals) => {
    session!.requested = name
    session!.application?.kill(name)
  }
  try {
    const running = await prepareCapture({
      identity,
      connection,
      lines,
      options,
      launchPath,
      port,
      heard: () => lines.ready || connectionClosed(connection),
    })
    session = running
    const environment = captureEnvironment(running.publicUrl, running.published, port, overrides)
    // Until the command runs, a signal ends this process as it ends any other.
    for (const name of signals) process.on(name, interrupted)
    application = running.application = startApplication(command, environment)
    if (application.pid === undefined)
      throw new CanvasError(`could not start ${command[0]} (${(await application).code})`)
    void application.then((result) => (running.exit = result))
    const startup = await awaitStartup(running, Date.now() + options.timeout * 1000)
    if (startup.kind === 'stop') return 0
    if (startup.kind === 'exit') return startup.status
    await awaitDisplay(running, startup.bootstrap)
    const done = await awaitContinuation(running)
    return done === 'stop' ? 0 : done
  } finally {
    if (application) await terminate(application)
    for (const name of signals) process.off(name, interrupted)
    connection.destroy()
  }
}

const connectionClosed = (socket: { readableEnded: boolean; destroyed: boolean }) =>
  socket.readableEnded || socket.destroyed

const signalNumber = (name: NodeJS.Signals) => os.signals[name] ?? 0
const signalled = (requested: NodeJS.Signals) => 128 + signalNumber(requested)
const exitStatus = ({ exitCode, signal }: { exitCode?: number; signal?: NodeJS.Signals }) =>
  exitCode ?? 128 + (signal ? signalNumber(signal) : 0)

/** `canvas preview` and `canvas open --preview`: serve a site through capture. */
export async function previewApplication(
  path: string,
  options: OriginOptions & { preview: 'directory' | 'file'; previewRoot?: string },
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
    let rel: string | undefined
    try {
      root = await realpath(options.previewRoot)
      if (!(await stat(root)).isDirectory()) throw new Error()
      rel = within(root, target)
      if (rel === undefined) throw new Error()
    } catch {
      throw new CanvasError('preview path must be inside the selected preview root')
    }
    launchPath = '/' + rel.split(sep).map(quoteSegment).join('/')
    if (info.isDirectory()) launchPath = rel === '' ? '/' : launchPath + '/'
  }
  return captureApplication(
    {
      command: [process.execPath, process.argv[1]!, 'internal', 'serve-preview', root],
      ready: 'http',
      probe: launchPath,
      env: [],
      timeout: 120,
      title: basename(target) || target,
      terminal: options.terminal,
      originRuntime: options.originRuntime,
    },
    launchPath,
  )
}
