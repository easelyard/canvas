import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { createConnection } from 'node:net'
import type { Duplex } from 'node:stream'
import { LineSplitter } from '../lines.ts'
import { tmpdir } from 'node:os'
import { posix, win32 } from 'node:path'
import { isRuntimeSession } from '../../shared/runtime-settings.ts'
import {
  herdrEndpoint,
  isNamedPipe,
  isRuntimeSocket,
  isSocketPath,
} from '../../shared/socket-path.ts'

export interface HerdrLocation {
  herdrSocket?: string
  herdrSession?: string
}
/** Two listeners of one upstream server; `client` is its native-client endpoint. */
export interface HerdrSockets {
  api: string
  client: string
}
export type HerdrSocketProvider = string | (() => Promise<Duplex>)
/** A herdr API endpoint: a socket path, a fresh socket per request, or a caller-owned socket. */
export type HerdrEndpoint = HerdrSocketProvider | Duplex

export function validateHerdrLocation(location: HerdrLocation): void {
  if (location.herdrSocket !== undefined && !isRuntimeSocket('herdr', location.herdrSocket))
    throw new Error('Herdr socket must be an absolute socket path')
  if (location.herdrSession !== undefined && !isRuntimeSession(location.herdrSession))
    throw new Error('Invalid herdr session name')
}

function configHome(env: NodeJS.ProcessEnv, windows: boolean) {
  if (env.XDG_CONFIG_HOME !== undefined) return env.XDG_CONFIG_HOME
  if (windows) {
    if (env.APPDATA !== undefined) return env.APPDATA
    if (env.USERPROFILE) return win32.join(env.USERPROFILE, 'AppData', 'Roaming')
  }
  return env.HOME !== undefined ? (windows ? win32 : posix).join(env.HOME, '.config') : tmpdir()
}

export function herdrSocketPaths(
  location: HerdrLocation,
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): HerdrSockets {
  validateHerdrLocation(location)
  const windows = platform === 'win32'
  const path = windows ? win32 : posix
  const session = location.herdrSession || 'default'
  const marker =
    location.herdrSocket ??
    path.join(
      configHome(env, windows),
      'herdr',
      ...(session === 'default' ? [] : ['sessions', session]),
      'herdr.sock',
    )
  const api = windows ? herdrEndpoint(marker) : marker
  const { dir, name } = path.parse(api)
  const client = path.join(dir, name + '-client.sock')
  if (!isSocketPath(api, platform) || !isSocketPath(client, platform))
    throw new Error('Invalid herdr socket path for this machine')
  return { api, client }
}

export async function localHerdrSockets(location: HerdrLocation): Promise<HerdrSockets> {
  const paths = herdrSocketPaths(location)
  if (isNamedPipe(paths.api)) return paths
  const found = (path: string) =>
    realpath(path).catch((error: NodeJS.ErrnoException) => {
      throw error.code === 'ENOENT'
        ? new Error(`Herdr is not running: no socket at ${path}`)
        : error
    })
  const [api, client] = await Promise.all([found(paths.api), found(paths.client)])
  if (!(await stat(api)).isSocket() || !(await stat(client)).isSocket())
    throw new Error('Herdr endpoint is not a Unix socket')
  return { api, client }
}

export function parseHerdrSockets(reply: unknown): HerdrSockets {
  let value = reply
  if (typeof reply === 'string') {
    try {
      value = JSON.parse(reply)
    } catch {
      throw new Error('Invalid herdr socket discovery response')
    }
  }
  if (!value || typeof value !== 'object')
    throw new Error('Invalid herdr socket discovery response')
  const paths = value as Record<string, unknown>
  for (const key of ['api', 'client'])
    if (typeof paths[key] !== 'string' || !isSocketPath(paths[key] as string))
      throw new Error('Invalid herdr socket discovery response')
  return { api: paths.api as string, client: paths.client as string }
}

/** One bounded newline-JSON API request; mutations are never retried. */
/** herdr answered, and its answer was an error: where it listens is right. */
export class HerdrApiError extends Error {}

export async function herdrApiRequest(
  endpoint: HerdrEndpoint,
  method: string,
  params: Record<string, unknown> = {},
  options: { timeoutMs?: number; maxResponseBytes?: number; signal?: AbortSignal } = {},
): Promise<Record<string, unknown>> {
  if (options.signal?.aborted) return Promise.reject(options.signal.reason)
  const socket =
    typeof endpoint === 'string'
      ? createConnection(endpoint)
      : typeof endpoint === 'function'
        ? await endpoint()
        : endpoint
  if (options.signal?.aborted) {
    socket.destroy()
    throw options.signal.reason
  }
  const id = randomUUID(),
    lines = new LineSplitter(options.maxResponseBytes ?? 8 * 1024 * 1024)
  return new Promise((resolve, reject) => {
    let settled = false
    const done = (error?: Error, result?: Record<string, unknown>) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', aborted)
      socket.destroy()
      if (error) reject(error)
      else resolve(result!)
    }
    const timer = setTimeout(
      () => done(new Error('Herdr API request timed out')),
      options.timeoutMs ?? 15_000,
    )
    timer.unref()
    const aborted = () => done(new DOMException('Herdr request cancelled', 'AbortError'))
    options.signal?.addEventListener('abort', aborted, { once: true })
    const request = () => socket.write(JSON.stringify({ id, method, params }) + '\n')
    if (typeof endpoint === 'string') socket.once('connect', request)
    else request()
    socket.on('error', (error) => done(new Error(`Herdr API connection failed: ${error.message}`)))
    socket.once('end', () => done(new Error('Herdr API closed before its response')))
    socket.on('data', (chunk: Buffer) => {
      if (settled) return
      let line: Buffer | undefined
      try {
        line = lines.push(chunk)[0]
      } catch {
        done(new Error('Herdr API response is too large'))
        return
      }
      if (!line) return
      try {
        const response = JSON.parse(line.toString('utf8'))
        if (!response || typeof response !== 'object' || response.id !== id)
          throw new Error('Invalid herdr API response')
        if (response.error)
          throw new HerdrApiError(
            typeof response.error.message === 'string'
              ? `herdr: ${response.error.message.slice(0, 500)}`
              : 'Herdr API request failed',
          )
        if (
          !response.result ||
          typeof response.result !== 'object' ||
          Array.isArray(response.result)
        )
          throw new Error('Invalid herdr API response')
        done(undefined, response.result)
      } catch (error) {
        done(error instanceof Error ? error : new Error('Invalid herdr API response'))
      }
    })
  })
}
