import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createConnection, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MachineRequest, StreamRequest } from '../shared/connect.ts'
import { ConnectionOffline, type ConnectService } from './connect.ts'
import { herdrSocketPaths } from './herdr/api.ts'
import { releaseConnection } from './lifecycle.ts'
import { Machines, setMachines } from './machine.ts'
import type { Connection } from './model.ts'
import type { RuntimeSnapshot } from './runtime.ts'
import * as runtimesModule from './runtimes.ts'
import { Store } from './state.ts'
import { testApp } from './test-app.ts'

const snapshot = {
  version: '0.9.5',
  protocol: 1,
  workspaces: [{ workspace_id: 'w1', label: 'Work' }],
  tabs: [{ workspace_id: 'w1', tab_id: 'w1:t1', label: 'Shell', agent_status: 'idle' }],
  panes: [{ tab_id: 'w1:t1', pane_id: 'w1:p1', agent_status: 'idle', focused: true }],
  layouts: [{ tab_id: 'w1:t1', focused_pane_id: 'w1:p1' }],
  agents: [],
}

async function serveHerdr(t: TestContext, apiPath: string, clientPath: string) {
  const clients = new Set<Socket>()
  const api = createServer((socket) => {
    clients.add(socket)
    socket.on('error', () => {})
    let input = ''
    socket.on('data', (chunk) => {
      input += chunk.toString()
      if (!input.includes('\n')) return
      const request = JSON.parse(input.split('\n')[0]!) as { id: string }
      socket.end(
        JSON.stringify({ id: request.id, result: { type: 'session_snapshot', snapshot } }) + '\n',
      )
    })
  })
  const client = createServer((socket) => socket.destroy())
  await once(api.listen(apiPath), 'listening')
  await once(client.listen(clientPath), 'listening')
  t.after(async () => {
    for (const s of clients) s.destroy()
    if (api.listening) await once(api.close(), 'close')
    if (client.listening) await once(client.close(), 'close')
  })
}

test('POST /api/runtimes/:id/start works uniformly across local, ssh and connect, and maps failures cleanly', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'cv-start-api-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const store = new Store(':memory:')
  t.after(() => store.close())
  store.access.addSession('browser')

  const connections: Connection[] = [
    store.saveConnection({ name: 'Local', transport: 'local' }),
    store.saveConnection({ name: 'Remote', transport: 'ssh', target: 'dev.example' }),
    store.saveConnection({ name: 'Paired', transport: 'connect' }),
  ]
  const runtimes = connections.map((connection, index) =>
    store.saveRuntime({
      connectionId: connection.id,
      name: `Herdr ${index}`,
      runtime: 'herdr',
      herdrSocket: join(root, `r${index}.sock`),
    }),
  )

  const started = new Set<string>()
  const seen: Array<{ connectionId: string; request: MachineRequest }> = []
  let mode: 'ok' | 'offline' | 'fail' = 'ok'

  const connect = {
    async request(connectionId: string, request: MachineRequest) {
      seen.push({ connectionId, request })
      if (request.operation === 'start-runtime') {
        if (mode === 'offline') throw new ConnectionOffline()
        if (mode === 'fail') throw new Error('herdr is not installed or not in PATH')
        const paths = herdrSocketPaths({ herdrSocket: request.socket })
        if (!started.has(paths.api)) {
          started.add(paths.api)
          await serveHerdr(t, paths.api, paths.client)
        }
        return { started: true }
      }
      if (request.operation === 'discover-runtime') {
        return herdrSocketPaths({ herdrSocket: request.socket })
      }
      throw new Error(`Unexpected request: ${request.operation}`)
    },
    async openStream(_connectionId: string, request: StreamRequest) {
      if (request.kind !== 'socket') throw new Error(`Unexpected stream: ${request.kind}`)
      return createConnection(request.path)
    },
  } as unknown as ConnectService

  setMachines(new Machines({ store, connect, host: '127.0.0.1', port: 3010, log: () => {} }))
  t.after(() => {
    for (const connection of connections) releaseConnection(connection.id)
    setMachines(undefined)
  })

  const answered: RuntimeSnapshot[] = []
  let refreshAllCalls = 0
  const app = testApp(store, {
    completionReads: { projectTopology: (_runtime, listing) => listing },
    terminals: { progress: () => new Map() },
    watchers: {
      refreshAll: () => void refreshAllCalls++,
      async start(runtime, run) {
        await run(runtime, new AbortController().signal)
        const listing = await snapshotRuntime(runtime)
        answered.push(listing)
        return listing
      },
      async read(runtime) {
        const listing = await snapshotRuntime(runtime)
        answered.push(listing)
        return listing
      },
    },
  })

  const snapshotRuntime = (
    runtime: Connection extends never ? never : Parameters<typeof runtimesModule.snapshot>[0],
  ) => runtimesModule.snapshot(runtime)

  const postStart = (id: string) =>
    app.request(`http://localhost/api/runtimes/${id}/start`, {
      method: 'POST',
      headers: {
        Host: 'localhost',
        Origin: 'http://localhost',
        Authorization: 'Bearer browser',
        'Content-Type': 'application/json',
      },
    })

  assert.equal((await postStart('missing')).status, 404)

  for (let i = 0; i < runtimes.length; i++) {
    const response = await postStart(runtimes[i]!.id)
    assert.equal(response.status, 200)
    const body = (await response.json()) as RuntimeSnapshot
    assert.equal(body.status, 'online')
    assert.equal(body.spaces.length, 1)
    assert.equal(body.spaces[0]!.terminals.length, 1)
  }
  assert.deepEqual(
    seen.filter((entry) => entry.request.operation === 'start-runtime'),
    connections.map((connection, index) => ({
      connectionId: connection.id,
      request: {
        operation: 'start-runtime',
        runtime: 'herdr',
        socket: join(root, `r${index}.sock`),
      },
    })),
  )
  assert.equal(answered.length, 3)

  mode = 'offline'
  const offline = await postStart(runtimes[2]!.id)
  assert.equal(offline.status, 409)
  assert.deepEqual(await offline.json(), { error: 'Connection offline' })

  mode = 'fail'
  const failed = await postStart(runtimes[0]!.id)
  assert.equal(failed.status, 502)
  assert.deepEqual(await failed.json(), { error: 'herdr is not installed or not in PATH' })

  // Global GET /api/topology is removed; targeted single-runtime GET and non-blocking POST refresh replace it.
  const removedGlobal = await app.request('http://localhost/api/topology', {
    headers: { Host: 'localhost', Authorization: 'Bearer browser' },
  })
  assert.equal(removedGlobal.status, 404)

  const singleMissing = await app.request('http://localhost/api/runtimes/missing/topology', {
    headers: { Host: 'localhost', Authorization: 'Bearer browser' },
  })
  assert.equal(singleMissing.status, 404)

  const single = await app.request(`http://localhost/api/runtimes/${runtimes[0]!.id}/topology`, {
    headers: { Host: 'localhost', Authorization: 'Bearer browser' },
  })
  assert.equal(single.status, 200)
  const singleBody = (await single.json()) as RuntimeSnapshot
  assert.equal(singleBody.id, runtimes[0]!.id)
  assert.equal(singleBody.status, 'online')
  assert.equal(answered.length, 4)

  const refreshed = await app.request('http://localhost/api/topology/refresh', {
    method: 'POST',
    headers: {
      Host: 'localhost',
      Origin: 'http://localhost',
      Authorization: 'Bearer browser',
      'Content-Type': 'application/json',
    },
  })
  assert.equal(refreshed.status, 204)
  assert.equal(refreshAllCalls, 1)
})
