// Test fixtures: the machine layer with no `canvas connect` process behind it.
//
// Requests are answered as the CLI answers them on this host (runtime discovery), and a stream is a
// socket to the path the machine named, so adapters speak the same code as against a real machine.
// Every call records the connection it was asked for: a runtime's own id is never one.
import { createConnection } from 'node:net'
import type { MachineRequest, StreamRequest } from '../shared/connect.ts'
import type { ConnectService } from './connect.ts'
import { localCoreSocket } from './core/endpoint.ts'
import { localHerdrSockets } from './herdr/api.ts'
import { Machines, setMachines } from './machine.ts'
import { Store } from './state.ts'

export interface StubMachine {
  /** Each machine request, with the connection id the server routed it by. */
  requests: Array<{ connectionId: string; request: MachineRequest }>
  /** Each machine stream, with the connection id the server routed it by. */
  streams: Array<{ connectionId: string; request: StreamRequest }>
  close(): void
}

/** Installs the one machine layer the runtime adapters ask for, on this host. */
export function stubMachines(): StubMachine {
  const store = new Store(':memory:')
  const requests: StubMachine['requests'] = []
  const streams: StubMachine['streams'] = []
  const connect = {
    async request(connectionId: string, request: MachineRequest) {
      requests.push({ connectionId, request })
      switch (request.operation) {
        case 'discover-runtime': {
          const location = { herdrSocket: request.socket, herdrSession: request.session }
          return request.runtime === 'hc'
            ? { socket: await localCoreSocket(location) }
            : await localHerdrSockets(location)
        }
        default:
          throw new Error(`Unexpected machine request: ${request.operation}`)
      }
    },
    async openStream(connectionId: string, request: StreamRequest) {
      streams.push({ connectionId, request })
      if (request.kind !== 'socket') throw new Error(`Unexpected machine stream: ${request.kind}`)
      return createConnection(request.path)
    },
  } as unknown as ConnectService
  setMachines(new Machines({ store, connect, host: '127.0.0.1', port: 3010, log: () => {} }))
  return { requests, streams, close: () => store.close() }
}
