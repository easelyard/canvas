// `canvas connect`: pairing this machine with one Canvas instance, and keeping that connection open.
import { setTimeout as sleep } from 'node:timers/promises'
import type { Duplex } from 'node:stream'
import WebSocket, { createWebSocketStream } from 'ws'
import { CONNECTION_REPLACED, CONNECT_PATH, HEARTBEAT_MS, type Build } from '../shared/connect.ts'
import {
  alreadyPaired,
  configSchema,
  readConfig,
  saveConfig,
  type ConnectConfig,
} from './config.ts'
import { openStream, runOperation } from './internal/machine.ts'
import { build, dial, handshake, Refused, unreachable, type Frames } from './internal/socket.ts'
import { replaceSelf } from './internal/update.ts'
import { CanvasError, UsageError } from './errors.ts'

/** Keep the code in the fragment so opening the URL never sends it to a web server. */
function parsePairUrl(value: string) {
  const url = URL.parse(value)
  if (!url) throw new UsageError('Use the Canvas connection URL')
  const code = /^#pair=([A-Za-z0-9_-]{43})$/u.exec(url.hash)?.[1]
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    !code
  )
    throw new UsageError('Use the complete Canvas connection URL')
  return { base: url.origin + url.pathname.replace(/\/+$/u, ''), code }
}

/** `canvas connect pair <url>`: one claim, one saved configuration, no running process. */
export async function pairCanvas(url: string, options: { replace?: boolean } = {}) {
  const { base, code } = parsePairUrl(url)
  const existing = options.replace ? undefined : await readConfig()
  const response = await fetch(`${base}${CONNECT_PATH}/pair`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionId: existing?.connectionId }),
  }).catch(() => {
    throw unreachable()
  })
  if (response.status === 409 && existing) throw new CanvasError(alreadyPaired(existing.name))
  if (response.status === 401)
    throw new CanvasError('Pairing code is invalid or expired. Reset pairing to get a new URL.')
  if (!response.ok) throw new CanvasError(`Canvas pairing failed (HTTP ${response.status})`)
  const config = configSchema.safeParse({ ...(await response.json()), endpoint: { url: base } })
  if (!config.success) throw new CanvasError('Canvas returned an invalid pairing response')
  await saveConfig(config.data, undefined, options.replace)
  return config.data
}

function buildLabel({ version, hash }: Build) {
  return hash ? `${version} (${hash.slice(0, 7)})` : version
}

async function requiredConfig(): Promise<ConnectConfig> {
  const config = await readConfig()
  if (!config)
    throw new CanvasError(
      'This machine is not connected to Canvas; run `canvas connect pair <url>`',
    )
  return config
}

/** Opens a socket that carries one short command, once the server accepted it. */
export async function commandConnection(): Promise<Duplex> {
  const config = await requiredConfig()
  const socket = dial(config.endpoint)
  const answer = await handshake(socket, config, 'command')
  if ('upgrade' in answer) {
    const code = await replaceSelf(socket, config, answer.upgrade, answer.frames).catch(
      (error: unknown) => {
        // The socket is this process's only other work; nothing may wait on it now.
        socket.terminate()
        throw error
      },
    )
    process.exit(code)
  }
  const stream = createWebSocketStream(socket, { autoDestroy: true })
  stream.once('end', () => {
    if (!stream.destroyed) stream.destroy()
  })
  return stream
}

/** `canvas connect`: keep this machine's connection open until interrupted. */
export async function runForeground(config?: ConnectConfig): Promise<never> {
  const current = config ?? (await requiredConfig())
  let delay = 500
  for (;;) {
    const socket = dial(current.endpoint)
    try {
      const answer = await handshake(socket, current, 'foreground')
      if ('upgrade' in answer) {
        process.stderr.write(
          `canvas: updating ${buildLabel(await build())} → ${buildLabel(answer.upgrade)}\n`,
        )
        const code = await replaceSelf(socket, current, answer.upgrade, answer.frames)
        process.exit(code)
      }
      process.stderr.write(`canvas: connected to ${answer.ready.connection.name}\n`)
      delay = 500
      if ((await serve(socket, current, answer.frames)) === CONNECTION_REPLACED) {
        process.stderr.write('canvas: another connection took over\n')
        // The old process may still have preview servers and open streams.
        process.exit(0)
      }
    } catch (error) {
      // The failed socket is this attempt's alone; the next attempt dials a new one.
      socket.terminate()
      if (error instanceof Refused) {
        process.stderr.write(`canvas: ${error.message}\n`)
        process.exit(1)
      }
      process.stderr.write(`canvas: ${(error as Error).message}; retrying\n`)
    }
    await sleep(delay)
    delay = Math.min(delay * 2, 30_000)
  }
}

/** What a foreground socket is asked, until it closes. */
function serve(socket: WebSocket, config: ConnectConfig, frames: Frames) {
  frames.consume((frame) => {
    if (frame.type === 'open') void openStream(frame, config)
    else if (frame.type === 'run') void runOperation(socket, frame)
  })
  // A link that breaks silently, as when a laptop sleeps, never closes; its pings only stop.
  const lost = setTimeout(() => socket.terminate(), 2.5 * HEARTBEAT_MS)
  socket.on('ping', () => lost.refresh())
  return new Promise<number>((resolve) =>
    socket.once('close', (code) => {
      clearTimeout(lost)
      resolve(code)
    }),
  )
}
