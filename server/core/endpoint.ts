import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'smol-toml'

export interface CoreLocation {
  herdrSocket?: string
  herdrSession?: string
}
export function validateCoreLocation(location: CoreLocation): void {
  if (
    location.herdrSocket !== undefined &&
    (!location.herdrSocket.startsWith('/') ||
      location.herdrSocket.length > 1000 ||
      /[:\x00-\x1f\x7f]/u.test(location.herdrSocket))
  )
    throw new Error('Core socket must be an absolute Unix socket path')
  if (
    location.herdrSession !== undefined &&
    (!/^[a-zA-Z0-9_.-]{1,64}$/u.test(location.herdrSession) ||
      ['.', '..'].includes(location.herdrSession))
  )
    throw new Error('Invalid core session name')
}

export function parseCoreSocket(text: string): string {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error('Invalid core socket discovery response')
  }
  if (
    !value ||
    typeof value !== 'object' ||
    !('socket' in value) ||
    typeof value.socket !== 'string'
  )
    throw new Error('Invalid core socket discovery response')
  try {
    validateCoreLocation({ herdrSocket: value.socket })
  } catch {
    throw new Error('Invalid core socket discovery response')
  }
  return value.socket
}

/**
 * Where a Core session listens on this machine: the explicit socket, then HC_SOCKET, the
 * `socket` of herdr-core's config.toml, and the runtime default. It reads one named config field
 * and never starts or changes Core. The server runs it here for a local connection and through the
 * Canvas CLI for an SSH one.
 */
export async function localCoreSocket(
  location: CoreLocation,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  validateCoreLocation(location)
  const session = location.herdrSession || env.HC_SESSION?.trim() || 'default'
  if (session === '.' || session === '..' || /[\x00-\x1f/\\:*?"<>|]/u.test(session))
    throw new Error('Invalid core session name')
  const home = env.HOME || homedir()
  let chosen = location.herdrSocket || env.HC_SOCKET
  if (!chosen) {
    let text: string | undefined
    try {
      text = await readFile(
        join(env.XDG_CONFIG_HOME || join(home, '.config'), 'herdr-core/config.toml'),
        'utf8',
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (text !== undefined) {
      let config: Record<string, unknown>
      try {
        config = parse(text)
      } catch {
        throw new Error('Cannot parse core config; supply an explicit socket path')
      }
      if (config.socket !== undefined && typeof config.socket !== 'string')
        throw new Error('Invalid core config socket')
      chosen = config.socket as string | undefined
    }
  }
  if (!chosen) {
    let run = env.XDG_RUNTIME_DIR
    if (!run) {
      const user = join('/run/user', String(process.getuid?.()))
      if ((await stat(user).catch(() => undefined))?.isDirectory()) run = user
    }
    chosen = run
      ? join(run, 'herdr-core', `${session}.sock`)
      : join(
          env.XDG_STATE_HOME || join(home, '.local/state'),
          'herdr-core',
          session,
          `${session}.sock`,
        )
  }
  if (!chosen.startsWith('/') || chosen.length > 1000 || /[\x00-\x1f\x7f:]/u.test(chosen))
    throw new Error('Core socket must be an absolute Unix socket path')
  let resolved: string
  try {
    resolved = await realpath(chosen)
  } catch {
    throw new Error(`Core is not running: no socket at ${chosen}`)
  }
  if (!(await stat(resolved)).isSocket()) throw new Error('Core endpoint is not a Unix socket')
  return resolved
}
