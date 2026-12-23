// Becoming the build the server ships: fetching its CLI, installing it and running it instead.
import { spawn } from 'node:child_process'
import { hash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type WebSocket from 'ws'
import type { Build, OpenFrame } from '../../shared/connect.ts'
import type { ConnectConfig } from '../config.ts'
import { CanvasError } from '../terminal.ts'
import { install, payloadRoot } from './install.ts'
import { dialStream, type Frames } from './socket.ts'

/** The server streams its CLI to a machine that runs another build; the machine becomes that build. */
async function fetchBuild(socket: WebSocket, config: ConnectConfig, server: Build, frames: Frames) {
  const opened = new Promise<OpenFrame>((resolve, reject) => {
    socket.once('close', () => reject(new CanvasError('Canvas connection closed')))
    frames.consume((frame) => {
      if (frame.type === 'open') resolve(frame)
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
    socket.on('message', (data: Buffer, binary: boolean) => {
      if (!binary) return
      total += data.length
      if (total > 64 * 1024 * 1024) {
        socket.terminate()
        reject(new CanvasError('Canvas sent an oversized CLI'))
        return
      }
      chunks.push(data)
    })
    socket.once('close', () => resolve(Buffer.concat(chunks)))
    socket.once('error', () => reject(new CanvasError('Canvas connection closed')))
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
