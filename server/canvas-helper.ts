// The bridge a source's `canvas` commands reach this server through, and its registry record.
import { createHash, randomUUID } from 'node:crypto'
import { ensureSocketTunnel } from './ssh-tunnels.ts'
import { join } from 'node:path'
import type { Source } from './state.ts'
import { runRemoteShell, shellQuote, validateSource } from './source-command.ts'
import { runOperation } from './source-cli.ts'
import { tunnelRequest } from './source-connections.ts'
import { nativeSocketForSource } from './runtimes.ts'

interface OpenBridgeRecord {
  version: 2
  nativeSocket: string
  socket: string
  secret: string
  node: string
  payload: string
}

function validateBridgeRecord(record: OpenBridgeRecord): void {
  if (
    record.version !== 2 ||
    ![record.nativeSocket, record.socket, record.node, record.payload].every(
      (path) => path.startsWith('/') && !/[:\x00-\x1f\x7f]/u.test(path),
    ) ||
    record.secret.length < 32 ||
    record.secret.length > 256 ||
    /[^A-Za-z0-9_-]/u.test(record.secret)
  )
    throw new Error('Invalid Canvas bridge registry record')
}

export async function writeRemoteBridgeRegistry(
  source: Source,
  record: OpenBridgeRecord,
): Promise<() => Promise<void>> {
  validateSource(source)
  if (source.transport !== 'ssh') throw new Error('Remote bridge registry requires an SSH source')
  validateBridgeRecord(record)
  const input = JSON.stringify(record)
  await runOperation(source, 'bridge-registry', ['write'], { input })
  let cleaned = false
  return async () => {
    if (cleaned) return
    await runOperation(source, 'bridge-registry', ['remove'], { input })
    cleaned = true
  }
}

export async function prepareOpenBridge(
  source: Source,
  localUnixSocket: string,
): Promise<{ nativeSocket: string; remoteSocket?: string; cleanup(): Promise<void> }> {
  validateSource(source)
  if (!localUnixSocket.startsWith('/') || /[:\x00-\x1f\x7f]/u.test(localUnixSocket))
    throw new Error('Local bridge socket path is invalid')
  const nativeSocket = await nativeSocketForSource(source)
  if (source.transport !== 'ssh') return { nativeSocket, cleanup: async () => {} }

  const prefix = createHash('sha256').update(source.id).digest('hex').slice(0, 12)
  const remoteDirectory = `/tmp/canvas-bridge-${prefix}-${randomUUID().replaceAll('-', '')}`
  const remoteSocket = join(remoteDirectory, 'open.sock')
  await runRemoteShell(source, `umask 077 && mkdir -m 700 -- ${shellQuote(remoteDirectory)}`)
  const cleanupRemote = async () => {
    await runRemoteShell(source, `rmdir -- ${shellQuote(remoteDirectory)}`)
  }
  try {
    const tunnel = await ensureSocketTunnel(
      tunnelRequest(
        source,
        {},
        { 'open.sock': { remotePath: remoteSocket, localPath: localUnixSocket } },
        cleanupRemote,
        `${source.id}:canvas-open`,
      ),
    )
    try {
      await runRemoteShell(
        source,
        `i=0; while [ "$i" -lt 400 ]; do if [ -S ${shellQuote(remoteSocket)} ]; then exit 0; fi; i=$((i+1)); sleep 0.025; done; exit 1`,
      )
    } catch (error) {
      await tunnel.close()
      throw error
    }
    let cleaned = false
    return {
      nativeSocket,
      remoteSocket: tunnel.remoteSockets['open.sock'],
      async cleanup() {
        if (cleaned) return
        cleaned = true
        await tunnel.close()
      },
    }
  } catch (error) {
    await cleanupRemote().catch(() => {})
    throw error
  }
}

/** Minimal named environment for runtime commands; never forwards server secrets. */
