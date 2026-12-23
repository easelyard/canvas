// Running commands on a connection: locally or over its SSH target.
import { execFile } from 'node:child_process'
import { hostname, userInfo } from 'node:os'
import type { RuntimeConnection, Connection } from './model.ts'
import { validateHerdrLocation } from './herdr/api.ts'
import { validateCoreLocation } from './core/endpoint.ts'

export const COMMAND_TIMEOUT = 15_000

export function shellQuote(value: string): string {
  if (value.includes('\0')) throw new Error('NUL is not allowed in command arguments')
  return `'${value.replaceAll("'", "'\\''")}'`
}

export function parseSshTarget(target: string): {
  destination: string
  port?: string
} {
  if (!target || /[\s\x00-\x1f\x7f]/u.test(target)) throw new Error('Invalid SSH target')
  if (target.startsWith('ssh://')) {
    let url: URL
    try {
      url = new URL(target)
    } catch {
      throw new Error('Invalid SSH URI')
    }
    if (
      url.protocol !== 'ssh:' ||
      url.password ||
      (url.pathname && url.pathname !== '/') ||
      url.search ||
      url.hash
    ) {
      throw new Error('Use ssh://[user@]host[:port] without passwords or paths')
    }
    const user = decodeURIComponent(url.username)
    const host = url.hostname
    if (
      !/^[a-zA-Z0-9_.-]*$/u.test(user) ||
      !/^(?:[a-zA-Z0-9_.-]+|\[[a-fA-F0-9:]+\])$/u.test(host) ||
      host.startsWith('-')
    ) {
      throw new Error('Invalid SSH host or user')
    }
    if (url.port && (+url.port < 1 || +url.port > 65535)) throw new Error('Invalid SSH port')
    return {
      destination: `${user ? `${user}@` : ''}${host}`,
      ...(url.port ? { port: url.port } : {}),
    }
  }
  if (!/^(?:[a-zA-Z0-9_.-]+@)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/u.test(target)) {
    throw new Error('Use an SSH config alias, user@host, or ssh://[user@]host[:port]')
  }
  return { destination: target }
}

export function validateConnection(connection: Connection | RuntimeConnection): void {
  if (
    !connection.id ||
    !connection.name ||
    !['local', 'ssh', 'connect'].includes(connection.transport)
  )
    throw new Error('Invalid connection')
  if (connection.transport === 'ssh') parseSshTarget(connection.target ?? '')
  if ('runtime' in connection) {
    if (connection.runtime === 'hc') validateCoreLocation(connection)
    else validateHerdrLocation(connection)
  }
  for (const value of [
    'herdrSession' in connection ? connection.herdrSession : undefined,
    connection.sshIdentityFile,
    connection.sshKnownHostsFile,
  ]) {
    if (value && /[\x00-\x1f\x7f]/u.test(value))
      throw new Error('Connection values cannot contain control characters')
  }
}

export function sshOptions(connection: Connection, extra: string[] = []): string[] {
  const ssh = parseSshTarget(connection.target!)
  const options = [
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'ConnectTimeout=8',
    '-o',
    'ServerAliveInterval=10',
    '-o',
    'ServerAliveCountMax=3',
  ]
  if (ssh.port) options.push('-p', ssh.port)
  if (connection.sshIdentityFile)
    options.push('-i', connection.sshIdentityFile, '-o', 'IdentitiesOnly=yes')
  if (connection.sshKnownHostsFile)
    options.push(
      '-o',
      `UserKnownHostsFile="${connection.sshKnownHostsFile.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`,
    )
  return [...options, ...extra, '--', ssh.destination]
}

export async function editorAuthority(
  connection: Connection,
): Promise<{ hostName: string; user: string; port: number }> {
  if (connection.transport === 'local') {
    const listener = process.env.CANVAS_HOST
    const hostName =
      process.env.CANVAS_PUBLIC_SSH_HOST ||
      (listener && !['0.0.0.0', '::', '127.0.0.1', 'localhost', '::1'].includes(listener)
        ? listener
        : hostname())
    return {
      hostName,
      user: userInfo().username,
      port: Number(process.env.CANVAS_PUBLIC_SSH_PORT || 22),
    }
  }
  // A paired Canvas Connect machine names no SSH address here: only its own people do.
  if (connection.transport !== 'ssh') throw new Error('The machine has no SSH address to open')
  // Resolve an existing connection's SSH alias and defaults on the Canvas server.
  // Only these three non-secret fields leave this function; identity paths,
  // jump commands and the rest of the client's configuration never enter URLs.
  const config = await execute({ file: 'ssh', args: ['-G', ...sshOptions(connection)] })
  const fields = new Map(
    config.split(/\r?\n/u).flatMap((line) => {
      const match = /^(hostname|user|port)\s+(.+)$/u.exec(line)
      return match ? [[match[1]!, match[2]!] as const] : []
    }),
  )
  const hostName = fields.get('hostname')?.replace(/^\[|\]$/g, '')
  const user = fields.get('user')
  const port = Number(fields.get('port'))
  if (!hostName || !user || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('SSH editor address could not be resolved')
  return { hostName, user, port }
}

export function commandEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
  }
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'SHELL',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'SSH_AUTH_SOCK',
    'XDG_RUNTIME_DIR',
    'XDG_CONFIG_HOME',
    'XDG_STATE_HOME',
    'XDG_DATA_HOME',
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

/** Close only Canvas-owned socket forwards; no workstation SSH configuration changes. */

/** Why a command failed, in one line. The command itself is never reported: here it can be a
 * whole remote bootstrap script, and this text is shown wherever the connection is. */
function failure(
  file: string,
  error: { killed?: boolean; code?: string | number | null; signal?: string | null },
): string {
  if (error.killed) return `Timed out after ${COMMAND_TIMEOUT / 1000} s`
  if (typeof error.code === 'number') return `${file} exited with code ${error.code}`
  if (error.code) return `${file} could not run (${error.code})`
  return `${file} stopped${error.signal ? ` (${error.signal})` : ''}`
}

export async function execute(
  command: { file: string; args: string[] },
  env = commandEnvironment(),
  signal?: AbortSignal,
): Promise<string> {
  return await new Promise((resolve, reject) => {
    execFile(
      command.file,
      command.args,
      {
        env,
        timeout: COMMAND_TIMEOUT,
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
        signal,
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr.trim().slice(0, 1200) || failure(command.file, error)
          reject(new Error(detail))
        } else resolve(stdout.trimEnd())
      },
    )
  })
}
