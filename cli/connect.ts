import { constants } from 'node:fs'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { homedir, platform } from 'node:os'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createConnection, type Socket } from 'node:net'
import { spawn, type ChildProcess } from 'node:child_process'
import type { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { readFile } from 'node:fs/promises'

export interface PairedCanvas {
  endpoint: string
  token: string
  connectionId: string
  name: string
}

export function pairUrl(value: string): { endpoint: string; token: string } {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Use a Canvas connection URL')
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    url.searchParams.size !== 1 ||
    !url.searchParams.has('token')
  )
    throw new Error('Use the complete Canvas connection URL')
  const token = url.searchParams.get('token')!
  if (!/^[A-Za-z0-9_-]{32,128}$/u.test(token)) throw new Error('Invalid Canvas connection token')
  url.search = ''
  url.pathname = url.pathname.replace(/\/$/u, '')
  return { endpoint: url.href.replace(/\/$/u, ''), token }
}

export async function pairCanvas(
  url: string,
  options: { configFile?: string; fetch?: typeof fetch } = {},
): Promise<PairedCanvas> {
  const { endpoint, token } = pairUrl(url)
  const response = await (options.fetch ?? fetch)(`${endpoint}/api/connect/pair`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: '{}',
  })
  if (!response.ok) throw new Error('Canvas rejected this connection token')
  const paired = (await response.json()) as Partial<PairedCanvas>
  if (
    typeof paired.connectionId !== 'string' ||
    typeof paired.name !== 'string' ||
    paired.endpoint !== undefined
  )
    throw new Error('Canvas returned an invalid pairing response')
  const result = { endpoint, token, connectionId: paired.connectionId, name: paired.name }
  await savePair(result, options.configFile ?? configFile())
  return result
}

function configFile() {
  const config =
    platform() === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(config, 'canvas', 'connect.json')
}

async function readPair(path = configFile()): Promise<PairedCanvas> {
  let value: unknown
  try {
    value = JSON.parse(await readFile(path, 'utf8'))
  } catch {
    throw new Error('No Canvas pairing found; run canvas connect pair <url> first')
  }
  if (
    !value ||
    typeof value !== 'object' ||
    !('endpoint' in value) ||
    typeof value.endpoint !== 'string' ||
    !('token' in value) ||
    typeof value.token !== 'string' ||
    !('connectionId' in value) ||
    typeof value.connectionId !== 'string' ||
    !('name' in value) ||
    typeof value.name !== 'string'
  )
    throw new Error('Canvas pairing is invalid; run canvas connect pair <url> again')
  return value as PairedCanvas
}

async function savePair(pair: PairedCanvas, path: string) {
  const directory = dirname(path)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(directory, `.connect.${randomBytes(8).toString('hex')}.tmp`)
  const file = await open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    0o600,
  )
  try {
    await file.writeFile(JSON.stringify(pair) + '\n')
    await file.sync()
    await file.close()
    await rename(temporary, path)
  } finally {
    await file.close().catch(() => {})
    await rm(temporary, { force: true })
  }
}

interface RunningOperation {
  child: ChildProcess
  kill(): void
}

interface RunningSocket {
  socket: Socket
  remoteClosed: boolean
}

const lane = { socket: 0, stdout: 1, stderr: 2, stdin: 3 } as const

function binaryFrame(id: number, channel: number, data: Uint8Array): Buffer {
  const frame = Buffer.allocUnsafe(5 + data.byteLength)
  frame.writeUInt32BE(id, 0)
  frame[4] = channel
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(frame, 5)
  return frame
}

function loaderArguments() {
  const loaders: string[] = []
  for (let index = 0; index < process.execArgv.length; index++) {
    const argument = process.execArgv[index]!
    if (argument === '--import' || argument === '--require')
      loaders.push(argument, process.execArgv[++index]!)
    else if (/^--(?:import|require)=/u.test(argument)) loaders.push(argument)
  }
  return loaders
}

function connectUrl(endpoint: string) {
  const url = new URL(endpoint)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname = `${url.pathname.replace(/\/+$/u, '')}/api/connect`
  url.search = ''
  return url
}

export function serveConnection(
  pair: PairedCanvas,
  options: { signal: AbortSignal; entry?: string },
): Promise<'closed' | 'rejected'> {
  const ws = new WebSocket(connectUrl(pair.endpoint))
  const operations = new Map<number, RunningOperation>()
  const sockets = new Map<number, RunningSocket>()
  let settled = false
  return new Promise((resolve) => {
    const finish = (result: 'closed' | 'rejected') => {
      if (settled) return
      settled = true
      options.signal.removeEventListener('abort', aborted)
      for (const operation of operations.values()) operation.kill()
      for (const { socket } of sockets.values()) socket.destroy()
      operations.clear()
      sockets.clear()
      ws.removeAllListeners()
      if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) ws.terminate()
      resolve(result)
    }
    const aborted = () => finish('closed')
    options.signal.addEventListener('abort', aborted, { once: true })

    const send = (message: object) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
    }

    ws.once('open', () => send({ type: 'auth', token: pair.token }))
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const frame = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)
        if (frame.length < 5) return
        const id = frame.readUInt32BE(0)
        const channel = frame[4]!
        const bytes = frame.subarray(5)
        if (channel === lane.stdin) {
          const input = operations.get(id)?.child.stdin
          if (input?.writable && !input.write(bytes)) {
            ws.pause()
            input.once('drain', () => ws.resume())
          }
        } else if (channel === lane.socket) {
          const socket = sockets.get(id)?.socket
          if (socket?.writable && !socket.write(bytes)) {
            ws.pause()
            socket.once('drain', () => ws.resume())
          }
        }
        return
      }

      let message: Record<string, unknown>
      try {
        const parsed: unknown = JSON.parse(data.toString())
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
        message = parsed as Record<string, unknown>
      } catch {
        return
      }
      if (message.type === 'ready') {
        if (message.connectionId !== pair.connectionId) finish('rejected')
        else if (process.stderr.isTTY)
          process.stderr.write(`Canvas connected: ${pair.name} (${pair.connectionId})\n`)
      } else if (message.type === 'exec') startOperation(message)
      else if (message.type === 'exec-stop' && typeof message.id === 'number')
        operations.get(message.id)?.kill()
      else if (
        message.type === 'socket-open' &&
        typeof message.id === 'number' &&
        typeof message.path === 'string'
      )
        openSocket(message.id, message.path)
      else if (typeof message.id === 'number' && message.type === 'stream-end') {
        if (operations.has(message.id)) operations.get(message.id)?.child.stdin?.end()
        else sockets.get(message.id)?.socket.pause()
      } else if (typeof message.id === 'number' && message.type === 'stream-close') {
        operations.get(message.id)?.kill()
        const running = sockets.get(message.id)
        if (running) {
          running.remoteClosed = true
          running.socket.destroy()
        }
      }
    })
    ws.once('close', (code) => finish(code === 1008 ? 'rejected' : 'closed'))
    ws.once('error', () => finish('closed'))

    function startOperation(message: Record<string, unknown>) {
      const { id, operation, args } = message
      if (
        typeof id !== 'number' ||
        !Number.isSafeInteger(id) ||
        typeof operation !== 'string' ||
        !Array.isArray(args) ||
        args.some((arg) => typeof arg !== 'string')
      ) {
        if (typeof id === 'number') send({ type: 'exec-exit', id, code: 2 })
        return
      }
      const entry =
        options.entry ??
        process.argv[1] ??
        fileURLToPath(new URL('./connection.mjs', import.meta.url))
      const child = spawn(
        process.execPath,
        [...loaderArguments(), entry, 'internal', operation, ...args],
        {
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      )
      let killing: ReturnType<typeof setTimeout> | undefined
      const running: RunningOperation = {
        child,
        kill() {
          if (child.exitCode !== null || child.signalCode !== null) return
          child.stdin?.destroy()
          child.kill('SIGTERM')
          killing ??= setTimeout(() => child.kill('SIGKILL'), 2000)
          killing.unref()
        },
      }
      operations.set(id, running)
      const sendOutput = (stream: Readable, channel: number) => {
        stream.on('data', (chunk: Buffer) => {
          if (ws.readyState !== WebSocket.OPEN) return
          ws.send(binaryFrame(id, channel, chunk), (error) => {
            if (error) stream.destroy?.(error)
            else if (ws.bufferedAmount < 512 * 1024) stream.resume?.()
          })
          if (ws.bufferedAmount > 1024 * 1024) stream.pause?.()
        })
      }
      if (child.stdout) sendOutput(child.stdout, lane.stdout)
      if (child.stderr) sendOutput(child.stderr, lane.stderr)
      child.once('close', (code) => {
        clearTimeout(killing)
        operations.delete(id)
        send({ type: 'exec-exit', id, code })
      })
    }

    function openSocket(id: number, path: string) {
      if (!path.startsWith('/') || path.length > 1000 || /[:\x00-\x1f\x7f]/u.test(path)) {
        send({ type: 'socket-error', id, error: 'Invalid Unix socket path' })
        return
      }
      const socket = createConnection(path)
      const running: RunningSocket = { socket, remoteClosed: false }
      sockets.set(id, running)
      socket.once('connect', () => send({ type: 'socket-opened', id }))
      socket.on('data', (chunk: Buffer) => {
        if (ws.readyState !== WebSocket.OPEN) return
        ws.send(binaryFrame(id, lane.socket, chunk), (error) => {
          if (error) socket.destroy(error)
          else ws.resume()
        })
        if (ws.bufferedAmount > 1024 * 1024) ws.pause()
      })
      socket.once('end', () => send({ type: 'stream-end', id }))
      socket.once('close', () => {
        sockets.delete(id)
        if (!running.remoteClosed) send({ type: 'stream-close', id })
      })
      socket.once('error', (error) => {
        sockets.delete(id)
        send({ type: 'socket-error', id, error: error.message })
      })
    }
  })
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

export async function runConnect(
  options: {
    configFile?: string
    entry?: string
    signal?: AbortSignal
  } = {},
) {
  const pair = await readPair(options.configFile)
  const controller = options.signal ? undefined : new AbortController()
  const signal = options.signal ?? controller!.signal
  const abort = () => controller?.abort()
  if (!options.signal) {
    process.once('SIGINT', abort)
    process.once('SIGTERM', abort)
  }
  try {
    let delay = 250
    while (!signal.aborted) {
      const result = await serveConnection(pair, { signal, entry: options.entry })
      if (result === 'rejected') throw new Error('Canvas rejected this connection')
      if (signal.aborted) return
      if (process.stderr.isTTY) process.stderr.write('Canvas disconnected; reconnecting\n')
      await pause(delay, signal)
      delay = Math.min(delay * 2, 5000)
    }
  } finally {
    if (!options.signal) {
      process.off('SIGINT', abort)
      process.off('SIGTERM', abort)
    }
  }
}

export async function connectCommand(args: string[]): Promise<number> {
  const [action, url, ...extra] = args
  if (action === '--help' || action === '-h' || action === 'help') {
    process.stdout.write('Usage: canvas connect | canvas connect pair <url>\n')
    return 0
  }
  if (action === undefined) {
    try {
      await runConnect()
      return 0
    } catch (error) {
      process.stderr.write(
        `canvas connect: ${error instanceof Error ? error.message : 'Connection failed'}\n`,
      )
      return 1
    }
  }
  if (action !== 'pair' || !url || extra.length) {
    process.stderr.write('Usage: canvas connect | canvas connect pair <url>\n')
    return 2
  }
  try {
    const paired = await pairCanvas(url)
    process.stdout.write(`Paired ${paired.name} (${paired.connectionId})\n`)
    return 0
  } catch (error) {
    process.stderr.write(
      `canvas connect: ${error instanceof Error ? error.message : 'Pairing failed'}\n`,
    )
    return 1
  }
}
