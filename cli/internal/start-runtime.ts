// Explicitly starts a configured runtime on this machine and waits until its socket answers.
import { execFile, spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { MachineRequest } from '../../shared/connect.ts'
import { isNamedPipe, isSocketPath } from '../../shared/socket-path.ts'
import { coreSocketPath } from '../../server/core/endpoint.ts'
import { herdrSocketPaths, validateHerdrLocation } from '../../server/herdr/api.ts'
import { CanvasError } from '../errors.ts'

const runFile = promisify(execFile)
const HERDR_READY_TIMEOUT_MS = 15_000
const CORE_START_TIMEOUT_MS = 20_000
const POLL_INTERVAL_MS = 50

type StartRuntimeRequest = Extract<MachineRequest, { operation: 'start-runtime' }>

function isSocketReachable(path: string, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const socket = createConnection(path)
    const finish = (reachable: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(reachable)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    timer.unref()
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

async function allReachable(paths: readonly string[]): Promise<boolean> {
  const checks = await Promise.all(paths.map((path) => isSocketReachable(path)))
  return checks.every(Boolean)
}

function searchDirs(
  runtime: 'hc' | 'herdr',
  env: NodeJS.ProcessEnv,
  home: string,
  platform: NodeJS.Platform,
  includeStandard: boolean,
): string[] {
  const pathKey =
    platform === 'win32'
      ? (Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH')
      : 'PATH'
  const fromPath = (env[pathKey] ?? '')
    .split(platform === 'win32' ? ';' : delimiter)
    .filter(Boolean)
  if (!includeStandard) return [...new Set(fromPath)]
  const extra =
    platform === 'win32'
      ? [
          ...(env.LOCALAPPDATA
            ? [join(env.LOCALAPPDATA, 'Programs', runtime === 'hc' ? 'herdr-core' : 'herdr')]
            : []),
          join(home, '.cargo', 'bin'),
        ]
      : [
          join(home, '.local', 'bin'),
          ...(platform === 'darwin' && runtime === 'hc'
            ? [
                join(home, '.local', 'share', 'herdr-core', 'current', 'Contents', 'MacOS'),
                join(home, '.local', 'share', 'herdr-core', 'Herdr Core.app', 'Contents', 'MacOS'),
              ]
            : []),
          '/opt/homebrew/bin',
          '/usr/local/bin',
          join(home, '.local', 'share', 'mise', 'shims'),
          join(home, '.nix-profile', 'bin'),
          '/run/current-system/sw/bin',
          join(home, '.cargo', 'bin'),
        ]
  return [...new Set([...fromPath, ...extra])]
}

async function isExecutable(path: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    const info = await stat(path)
    if (!info.isFile()) return false
    if (platform !== 'win32') await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

async function isHerdrCoreBinary(path: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  try {
    const { stdout } = await runFile(path, ['--version'], {
      env,
      timeout: 3_000,
      maxBuffer: 16 * 1024,
      windowsHide: true,
    })
    return stdout.trimStart().startsWith('hc ')
  } catch {
    return false
  }
}

async function findBinary(
  runtime: 'hc' | 'herdr',
  env: NodeJS.ProcessEnv,
  home: string,
  platform: NodeJS.Platform,
  includeStandard: boolean,
): Promise<string | undefined> {
  const names =
    runtime === 'hc'
      ? platform === 'win32'
        ? ['herdr-core.exe', 'hc.exe']
        : ['herdr-core', 'hc']
      : platform === 'win32'
        ? ['herdr.exe']
        : ['herdr']
  for (const dir of searchDirs(runtime, env, home, platform, includeStandard)) {
    for (const name of names) {
      const candidate = join(dir, name)
      if (!(await isExecutable(candidate, platform))) continue
      if (runtime === 'hc' && !(await isHerdrCoreBinary(candidate, env))) continue
      return candidate
    }
  }
  return undefined
}

function commandError(name: string, error: unknown): string {
  const detail = error as {
    stderr?: string
    stdout?: string
    killed?: boolean
    code?: string | number | null
    signal?: string | null
    message?: string
  }
  for (const stream of [detail.stderr, detail.stdout]) {
    const line = stream
      ?.split(/\r?\n/u)
      .map((entry) => entry.trim())
      .find(Boolean)
    if (line) return line.slice(0, 500)
  }
  if (detail.killed) return `Timed out starting ${name}`
  if (typeof detail.code === 'number') return `${name} exited with code ${detail.code}`
  if (detail.code) return `${name} could not run (${detail.code})`
  if (detail.signal) return `${name} stopped (${detail.signal})`
  return detail.message?.split('\n')[0] || `Failed to start ${name}`
}

interface StartContext {
  env: NodeJS.ProcessEnv
  home: string
  platform: NodeJS.Platform
  timeoutMs: number
  pollIntervalMs: number
  includeStandard: boolean
}

async function startCore(
  request: StartRuntimeRequest,
  ctx: StartContext,
): Promise<{ started: boolean }> {
  const { env, home, platform, timeoutMs, pollIntervalMs, includeStandard } = ctx
  const location = { herdrSocket: request.socket, herdrSession: request.session }
  const expected = await coreSocketPath(location, env)
  if (!isSocketPath(expected, platform))
    throw new CanvasError('Invalid core socket path for this machine')
  if (await isSocketReachable(expected)) return { started: false }

  const binary = await findBinary('hc', env, home, platform, includeStandard)
  if (!binary) throw new CanvasError('herdr-core (hc) is not installed or not in PATH')

  const childEnv: NodeJS.ProcessEnv = { ...env }
  if (location.herdrSocket) childEnv.HC_SOCKET = location.herdrSocket
  if (location.herdrSession) childEnv.HC_SESSION = location.herdrSession

  try {
    await runFile(binary, ['server', 'start'], {
      env: childEnv,
      cwd: home,
      timeout: timeoutMs,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    })
  } catch (error) {
    throw new CanvasError(commandError('herdr-core', error))
  }

  const deadline = Date.now() + Math.min(timeoutMs, 2_000)
  while (Date.now() < deadline) {
    if (await isSocketReachable(expected)) return { started: true }
    await sleep(pollIntervalMs)
  }
  if (await isSocketReachable(expected)) return { started: true }
  throw new CanvasError(`Core started but no socket answered at ${expected}`)
}

async function startHerdr(
  request: StartRuntimeRequest,
  ctx: StartContext,
): Promise<{ started: boolean }> {
  const { env, home, platform, timeoutMs, pollIntervalMs, includeStandard } = ctx
  const location = { herdrSocket: request.socket, herdrSession: request.session }
  validateHerdrLocation(location)
  if (location.herdrSocket !== undefined && isNamedPipe(location.herdrSocket)) {
    throw new CanvasError(
      'Cannot start herdr with a raw Windows named pipe; use a socket file path instead',
    )
  }
  const paths = herdrSocketPaths(location, env, platform)
  const targets = [paths.api, paths.client]
  if (await allReachable(targets)) return { started: false }

  const binary = await findBinary('herdr', env, home, platform, includeStandard)
  if (!binary) throw new CanvasError('herdr is not installed or not in PATH')

  const childEnv: NodeJS.ProcessEnv = { ...env }
  delete childEnv.HERDR_ENV
  delete childEnv.HERDR_CLIENT_SOCKET_PATH
  if (!childEnv.HERDR_STARTUP_CWD) childEnv.HERDR_STARTUP_CWD = home

  let args: string[]
  if (location.herdrSocket) {
    args = ['server']
    childEnv.HERDR_SOCKET_PATH = location.herdrSocket
    if (location.herdrSession) childEnv.HERDR_SESSION = location.herdrSession
    else delete childEnv.HERDR_SESSION
  } else {
    delete childEnv.HERDR_SOCKET_PATH
    delete childEnv.HERDR_SESSION
    args =
      location.herdrSession && location.herdrSession !== 'default'
        ? ['server', '--session', location.herdrSession]
        : ['server']
  }

  const child = spawn(binary, args, {
    env: childEnv,
    cwd: home,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  let spawnError: Error | undefined
  let exited: { code: number | null; signal: NodeJS.Signals | null } | undefined
  const onError = (error: Error) => {
    spawnError = error
  }
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    exited = { code, signal }
  }
  child.once('error', onError)
  child.once('exit', onExit)
  child.unref()

  const deadline = Date.now() + timeoutMs
  try {
    while (Date.now() < deadline) {
      if (spawnError) throw new CanvasError(commandError('herdr', spawnError))
      if (await allReachable(targets)) return { started: true }
      if (exited) {
        throw new CanvasError(
          exited.code !== null
            ? `herdr exited with code ${exited.code}`
            : `herdr stopped${exited.signal ? ` (${exited.signal})` : ''}`,
        )
      }
      await sleep(pollIntervalMs)
    }
    if (await allReachable(targets)) return { started: true }
    throw new CanvasError(`Timed out waiting for herdr socket at ${paths.api}`)
  } finally {
    child.removeListener('error', onError)
    child.removeListener('exit', onExit)
  }
}

/** Explicitly starts the requested local runtime if not already accepting connections. */
export async function startLocalRuntime(
  request: StartRuntimeRequest,
  options: {
    env?: NodeJS.ProcessEnv
    platform?: NodeJS.Platform
    timeoutMs?: number
    pollIntervalMs?: number
    searchStandardDirs?: boolean
  } = {},
): Promise<{ started: boolean }> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const home = env.HOME || env.USERPROFILE || homedir()
  const pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS
  const includeStandard = options.searchStandardDirs ?? true
  if (request.runtime === 'hc')
    return startCore(request, {
      env,
      home,
      platform,
      timeoutMs: options.timeoutMs ?? CORE_START_TIMEOUT_MS,
      pollIntervalMs,
      includeStandard,
    })
  if (request.runtime === 'herdr')
    return startHerdr(request, {
      env,
      home,
      platform,
      timeoutMs: options.timeoutMs ?? HERDR_READY_TIMEOUT_MS,
      pollIntervalMs,
      includeStandard,
    })
  throw new CanvasError('Unsupported runtime')
}
