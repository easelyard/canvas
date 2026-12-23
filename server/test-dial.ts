// Test fixtures: a runtime socket on this machine, opened the way a machine stream is handed over.
import { once } from 'node:events'
import { createConnection } from 'node:net'

export async function dial(path: string) {
  const socket = createConnection(path)
  await once(socket, 'connect')
  return socket
}
