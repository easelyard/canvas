// Test fixture: the server's machine sockets over a Unix socket, and a machine paired with them.
import { createServer } from 'node:http'
import { join } from 'node:path'
import { WebSocketServer } from 'ws'
import { CONNECT_PATH } from '../shared/connect.ts'
import { saveConfig } from '../cli/config.ts'
import type { CommandSockets } from './command-sockets.ts'
import { ConnectService } from './connect.ts'
import { MachineSockets } from './machine-sockets.ts'
import type { Connection } from './model.ts'
import type { Store } from './state.ts'

/**
 * Serves commands at a socket under `root`, and pairs the machine whose configuration is under
 * `config` with `connection`, as `canvas connect pair` would leave it.
 */
export async function serveMachine(options: {
  root: string
  config: string
  store: Store
  connection: Connection
  commands: Pick<CommandSockets, 'serve'>
}) {
  const { root, config, store, connection, commands } = options
  const connect = new ConnectService()
  const machines = new MachineSockets({ store, connect, commands })
  const endpoint = join(root, 'connect.sock')
  const server = createServer((_request, response) => response.writeHead(404).end())
  const sockets = new WebSocketServer({ server, path: CONNECT_PATH, maxPayload: 128 * 1024 })
  sockets.on('connection', (ws) => machines.serve(ws))
  await new Promise<void>((resolve) => server.listen(endpoint, resolve))
  const token = store.access.issueConnectionToken(connection.id)
  await saveConfig(
    { endpoint: { unix: endpoint }, token, connectionId: connection.id, name: connection.name },
    join(config, 'canvas', 'connect.json'),
  )
  return {
    endpoint,
    token,
    connect,
    machines,
    async close() {
      for (const ws of sockets.clients) ws.terminate()
      connect.close()
      await new Promise((resolve) => sockets.close(resolve))
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
