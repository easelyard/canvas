import { RequestError } from '../errors.ts'
import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'smol-toml'
import { isRuntimeSession } from '../../shared/runtime-settings.ts'
import { isNamedPipe, isSocketPath } from '../../shared/socket-path.ts'

export interface CoreLocation {
  herdrSocket?: string
  herdrSession?: string
}
export function validateCoreLocation(location: CoreLocation): void {
  if (location.herdrSocket !== undefined && !isSocketPath(location.herdrSocket))
    throw new RequestError(400, 'Core socket must be an absolute socket path')
  if (location.herdrSession !== undefined && !isRuntimeSession(location.herdrSession))
    throw new RequestError(400, 'Invalid core session name')
}

export function parseCoreSocket(reply: unknown): string {
  if (
    !reply ||
    typeof reply !== 'object' ||
    !('socket' in reply) ||
    typeof reply.socket !== 'string'
  )
    throw new Error('Invalid core socket discovery response')
  try {
    validateCoreLocation({ herdrSocket: reply.socket })
  } catch {
    throw new Error('Invalid core socket discovery response')
  }
  return reply.socket
}

function coreSession(location: CoreLocation, env: NodeJS.ProcessEnv) {
  const session = location.herdrSession || env.HC_SESSION?.trim() || 'default'
  if (session === '.' || session === '..' || /[\x00-\x1f/\\:*?"<>|]/u.test(session))
    throw new RequestError(400, 'Invalid core session name')
  return session
}

function configHome(env: NodeJS.ProcessEnv, home: string) {
  return (
    env.XDG_CONFIG_HOME ||
    (process.platform === 'win32'
      ? (env.APPDATA ?? join(env.USERPROFILE ?? homedir(), 'AppData', 'Roaming'))
      : join(home, '.config'))
  )
}

/** The `socket` of herdr-core's config.toml, when there is one. */
async function configSocket(env: NodeJS.ProcessEnv, home: string): Promise<string | undefined> {
  let text: string | undefined
  try {
    text = await readFile(join(configHome(env, home), 'herdr-core/config.toml'), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (text === undefined) return undefined
  let config: Record<string, unknown>
  try {
    config = parse(text)
  } catch {
    throw new Error('Cannot parse core config; supply an explicit socket path')
  }
  if (config.socket !== undefined && typeof config.socket !== 'string')
    throw new Error('Invalid core config socket')
  return config.socket as string | undefined
}

async function defaultSocket(env: NodeJS.ProcessEnv, session: string, home: string) {
  if (process.platform === 'win32') {
    const user = (env.USERNAME ?? '').replace(/[^a-zA-Z0-9]/gu, '')
    return '\\\\.\\pipe\\herdr-core-' + user + '-' + session + '.sock'
  }
  let run = env.XDG_RUNTIME_DIR
  if (!run) {
    const user = join('/run/user', String(process.getuid?.()))
    if ((await stat(user).catch(() => undefined))?.isDirectory()) run = user
  }
  return run
    ? join(run, 'herdr-core', `${session}.sock`)
    : join(
        env.XDG_STATE_HOME || join(home, '.local/state'),
        'herdr-core',
        session,
        `${session}.sock`,
      )
}

async function activeSocket(chosen: string) {
  if (!isSocketPath(chosen, process.platform))
    throw new Error('Invalid core socket path for this machine')
  // A named pipe is resolved by the machine's own client, not by this filesystem.
  if (isNamedPipe(chosen)) return chosen
  let resolved: string
  try {
    resolved = await realpath(chosen)
  } catch {
    throw new Error(`Core is not running: no socket at ${chosen}`)
  }
  if (!(await stat(resolved)).isSocket()) throw new Error('Core endpoint is not a Unix socket')
  return resolved
}

/**
 * Where a Core session is expected to listen on this machine: the explicit socket, then HC_SOCKET,
 * the `socket` of herdr-core's config.toml, and the runtime default.
 */
export async function coreSocketPath(
  location: CoreLocation,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  validateCoreLocation(location)
  const session = coreSession(location, env)
  const home = env.HOME || homedir()
  return (
    location.herdrSocket ||
    env.HC_SOCKET ||
    (await configSocket(env, home)) ||
    (await defaultSocket(env, session, home))
  )
}

/**
 * Where a Core session listens on this machine: the explicit socket, then HC_SOCKET, the
 * `socket` of herdr-core's config.toml, and the runtime default. It reads one named config field
 * and never starts or changes Core. It runs on the connection's own machine, local or SSH, through
 * that machine's `canvas connect`.
 */
export async function localCoreSocket(
  location: CoreLocation,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  return activeSocket(await coreSocketPath(location, env))
}
