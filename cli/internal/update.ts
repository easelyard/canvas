// Becoming the build the server ships: fetching its CLI, installing it and running it instead.
import { spawn } from 'node:child_process'
import { hash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type WebSocket from 'ws'
import type { Build, OpenFrame } from '../../shared/connect.ts'
import type { ConnectConfig } from '../config.ts'
import { CanvasError } from '../errors.ts'
import { install, payloadRoot } from './install.ts'
import { dialStream, type Frames } from './socket.ts'

const OPEN_TIMEOUT_MS = 30_000
const BUNDLE_IDLE_TIMEOUT_MS = 30_000
const BUNDLE_TOTAL_TIMEOUT_MS = 120_000

/** The server streams its CLI to a machine that runs another build; the machine becomes that build. */
async function fetchBuild(socket: WebSocket, config: ConnectConfig, server: Build, frames: Frames) {
  const opened = new Promise<OpenFrame>((resolve, reject) => {
    let settled = false
    const settle = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.off('close', onClose)
      socket.off('error', onError)
      fn()
    }
    const onClose = () => settle(() => reject(new CanvasError('Canvas connection closed')))
    const onError = () => settle(() => reject(new CanvasError('Canvas connection closed')))
    const timer = setTimeout(
      () => settle(() => reject(new CanvasError('Timed out waiting for Canvas CLI update'))),
      OPEN_TIMEOUT_MS,
    )
    timer.unref()
    socket.once('close', onClose)
    socket.once('error', onError)
    frames.consume((frame) => {
      if (frame.type === 'open') settle(() => resolve(frame))
    })
  })
  const { id, stream } = await opened
  if (stream.kind !== 'bundle') throw new CanvasError('Invalid Canvas CLI response')
  const payload = await collectBundle(await dialStream(config, id))
  if (hash('sha256', payload) !== server.hash) throw new CanvasError('Canvas sent a damaged CLI')
  const incoming = await stageIncoming(payload)
  const { payload: installed } = await install(server.hash, process.execPath, incoming)
  return installed
}

/** Stages a downloaded build as the bootstrap does: a private incoming directory holding canvas.mjs. */
async function stageIncoming(bytes: Buffer) {
  const root = payloadRoot()
  await mkdir(root, { recursive: true, mode: 0o700 })
  const directory = await mkdtemp(join(root, '.incoming.'))
  const path = join(directory, 'canvas.mjs')
  await writeFile(path, bytes, { mode: 0o600 })
  return path
}

/** The server's CLI bundle, read from its stream until the server closes it. */
function collectBundle(socket: WebSocket) {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let settled = false
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      clearTimeout(idleTimer)
      clearTimeout(totalTimer)
    }
    const fail = (message: string) => {
      if (settled) return
      settled = true
      cleanup()
      socket.terminate()
      reject(new CanvasError(message))
    }
    const armIdle = () => {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(
        () => fail('Timed out receiving Canvas CLI update'),
        BUNDLE_IDLE_TIMEOUT_MS,
      )
      idleTimer.unref()
    }
    const totalTimer = setTimeout(
      () => fail('Timed out receiving Canvas CLI update'),
      BUNDLE_TOTAL_TIMEOUT_MS,
    )
    totalTimer.unref()
    armIdle()
    socket.on('message', (data: Buffer, binary: boolean) => {
      if (!binary || settled) return
      armIdle()
      total += data.length
      if (total > 64 * 1024 * 1024) {
        fail('Canvas sent an oversized CLI')
        return
      }
      chunks.push(data)
    })
    socket.once('close', () => {
      if (settled) return
      settled = true
      cleanup()
      resolve(Buffer.concat(chunks))
    })
    socket.once('error', () => fail('Canvas connection closed'))
  })
}

/** Runs the server's build with this process's arguments, and resolves with its exit code. */
export async function replaceSelf(
  socket: WebSocket,
  config: ConnectConfig,
  server: Build,
  frames: Frames,
): Promise<number> {
  const payload = await fetchBuild(socket, config, server, frames)
  socket.close()
  const args = [payload, ...process.argv.slice(2)]
  // POSIX keeps the PID and terminal across any number of upgrades.
  if (process.platform !== 'win32' && process.execve)
    process.execve(process.execPath, [process.execPath, ...args])

  const child = spawn(process.execPath, args, { stdio: 'inherit' })
  const [code] = await once(child, 'exit')
  return code ?? 1
}
