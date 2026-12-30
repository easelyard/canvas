// The sockets machines dial at `/api/connect`. Each signs in with its connection's token, then says
// what it is for: the connection's foreground link, one short command, or a stream asked of it.
import WebSocket, { createWebSocketStream, type RawData } from 'ws'
import type { Build, ReadyFrame, UpgradeFrame } from '../shared/connect.ts'
import { buildInfo } from './build-info.ts'
import { bundled, cliPayload } from './cli-payload.ts'
import type { CommandSockets } from './command-sockets.ts'
import type { ConnectService } from './connect.ts'
import type { Connection } from './model.ts'
import type { Store } from './state.ts'

/** How long a machine may take over each of its first two frames. */
const FRAME_MS = 5_000

/** A frame's fields; none for anything but a JSON object. */
function frameOf(data: RawData, binary: boolean): Record<string, unknown> {
  try {
    const frame: unknown = binary ? undefined : JSON.parse(data.toString())
    return Object(frame)
  } catch {
    return {}
  }
}

/** A machine runs the CLI this server ships; one from source has no hash, and suits another. */
const sameBuild = (client: Build, server: Build) =>
  client.hash ? client.hash === server.hash : !bundled

export class MachineSockets {
  /** The connection each signed-in socket belongs to. */
  private readonly owners = new Map<WebSocket, string>()
  private readonly services

  constructor(services: {
    store: Store
    connect: ConnectService
    commands: Pick<CommandSockets, 'serve'>
  }) {
    this.services = services
  }

  serve(ws: WebSocket) {
    const { store, connect } = this.services
    const refuse = (reason: string) => ws.close(1008, reason)
    // A slow link may do better next time; only a refusal makes the machine give up.
    const timer = setTimeout(() => ws.close(1013, 'Sign-in timed out'), FRAME_MS)
    timer.unref()
    // A protocol error here ends this machine link, never the server.
    ws.on('error', () => {})
    ws.once('close', () => {
      clearTimeout(timer)
      this.owners.delete(ws)
    })
    ws.once('message', (data, binary) => {
      const { type, token } = frameOf(data, binary)
      if (type !== 'auth' || typeof token !== 'string') return refuse('Authentication required')
      const connection = store.access.connectionForToken(token)
      if (!connection) return refuse('Connection token rejected')
      this.owners.set(ws, connection.id)
      timer.refresh()
      ws.once('message', (data, binary) => {
        clearTimeout(timer)
        const frame = frameOf(data, binary)
        if (frame.type === 'stream') {
          if (typeof frame.id !== 'string' || !connect.acceptStream(connection.id, frame.id, ws))
            refuse('Stream rejected')
        } else if (frame.type === 'hello')
          void this.hello(connection, ws, frame).catch(() => ws.close(1011, 'Canvas failed'))
        else refuse('Authentication required')
      })
    })
  }

  /** The machine says what it runs: this build, or one to replace itself with. */
  private async hello(connection: Connection, ws: WebSocket, frame: Record<string, unknown>) {
    const { connect, commands } = this.services
    const { bytes, hash } = await cliPayload()
    const server: Build = { version: buildInfo.version, hash }
    // The machine may have gone while the build was read: nothing is registered for a dead link.
    if (ws.readyState !== WebSocket.OPEN) return
    const build = Object(frame.build)
    if (
      typeof build.version !== 'string' ||
      typeof build.hash !== 'string' ||
      !['foreground', 'command'].includes(frame.role as string)
    )
      return ws.close(1008, 'Invalid hello')
    if (!sameBuild(build, server)) {
      ws.send(JSON.stringify({ type: 'upgrade', server } satisfies UpgradeFrame))
      const bundle = { kind: 'bundle' } as const
      const stream = await connect.offer(ws, connection.id, bundle, { timeoutMs: 30_000 })
      stream.end(bytes)
      return
    }
    const { id, name } = connection
    ws.send(
      JSON.stringify({ type: 'ready', server, connection: { id, name } } satisfies ReadyFrame),
    )
    // Taken over in the same turn: nothing the machine now says can come before its reader.
    if (frame.role === 'foreground') connect.register(id, ws)
    else {
      const stream = createWebSocketStream(ws, { autoDestroy: true })
      stream.once('end', () => {
        if (!stream.destroyed) stream.destroy()
      })
      // CommandSockets pauses the stream while waiting for approvals; destroy on peer close when drained.
      ws.once('close', () => {
        if (!stream.destroyed && stream.readableLength === 0) stream.destroy()
      })
      commands.serve(connection, stream)
    }
  }

  /** A connection is gone: so is every link its machine made, those still signing in included. */
  closeConnection(connectionId: string) {
    for (const [ws, owner] of this.owners) if (owner === connectionId) ws.terminate()
  }
}
