import test from 'node:test'
import assert from 'node:assert/strict'
import type { TerminalChannel } from './terminal-channels.ts'
import { connectionKey, connectionRuntime, type Connection } from './model.ts'
import { Store } from './state.ts'
import { TerminalManager } from './terminals.ts'
import { testConnectionId } from './test-ids.ts'
import { testRuntimeConnection } from './test-runtime.ts'
import { testApp } from './test-app.ts'
import { CompletionReads } from './completion-reads.ts'

const connection: Connection = {
  id: testConnectionId(),
  name: 'Original',
  transport: 'ssh',
  target: 'ssh://fixture@host-a',
}
const runtime = testRuntimeConnection(connection, { herdrSocket: '/fixture/a.sock' })
function setup(store: Store) {
  store.saveConnection(connection)
  store.saveRuntime(runtime)
  return store.directory.register(runtime.id, 'space', 'window', 'Window')
}
const socket = () => ({ readyState: 1 }) as unknown as TerminalChannel

function entry(manager: TerminalManager, key: string, currentRuntime = runtime) {
  const terminal = {
    connectionId: currentRuntime.connectionId,
    runtimeId: currentRuntime.id,
    terminalId: key,
    connectionKey: connectionKey(currentRuntime),
    closed: false,
    clients: new Set<TerminalChannel>(),
    async join(ws: TerminalChannel) {
      this.clients.add(ws)
    },
    closeWhenUnwatched() {},
    async close() {
      this.closed = true
      this.clients.clear()
      manager.entries.delete(key)
    },
  }
  manager.entries.set(key, Promise.resolve(terminal) as never)
  return terminal
}

for (const method of ['PATCH', 'DELETE'] as const)
  test(`${method} retires a connection through machine cleanup and configuration commit`, async (t) => {
    const store = new Store(':memory:'),
      manager = new TerminalManager({
        store,
        reads: new CompletionReads(store),
        normalSize: () => ({ cols: 80, rows: 24 }),
      })
    t.after(async () => {
      await manager.closeAll()
      store.close()
    })
    const key = setup(store)
    store.access.addSession('fixture')
    const cleaning = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>()
    t.after(() => release.resolve())
    const app = testApp(store, {
      terminals: manager,
      closeConnection: async () => {
        cleaning.resolve()
        await release.promise
      },
    })
    const request = async (verb: string, body?: unknown) =>
      app.request(`http://localhost/api/connections/${connection.id}`, {
        method: verb,
        headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    const previous = entry(manager, key)
    await manager.connect(key, socket())
    const changing = request(
      method,
      method === 'PATCH' ? { target: 'ssh://fixture@host-b' } : undefined,
    )
    await Promise.race([
      cleaning.promise,
      changing.then(async (response) =>
        assert.fail(`request ended before cleanup: ${response.status} ${await response.text()}`),
      ),
    ])
    assert.equal(previous.closed, true)
    assert.deepEqual(store.get('connection', connection.id), connection)
    await assert.rejects(manager.connect(key, socket()), /closing/)
    assert.equal(manager.entries.size, 0, 'cleanup cannot admit another old-endpoint attachment')
    const concurrent = await request(
      method,
      method === 'PATCH' ? { target: 'ssh://fixture@host-c' } : undefined,
    )
    assert.equal(concurrent.status, 400)
    assert.match((await concurrent.json()).error, /already changing/)
    if (method === 'PATCH')
      assert.equal((await request('PATCH', { name: 'Renamed while closing' })).status, 200)
    release.resolve()
    assert.equal((await changing).status, 200)
    assert.equal(manager.entries.size, 0)
    if (method === 'DELETE') assert.equal(store.get('connection', connection.id), undefined)
    else {
      const current = store.get<Connection>('connection', connection.id)!
      assert.equal(current.target, 'ssh://fixture@host-b')
      assert.equal(
        current.name,
        'Renamed while closing',
        'a partial endpoint patch preserves a concurrent name-only edit',
      )
      const nextRuntime = connectionRuntime(current, runtime)
      const next = store.directory.register(runtime.id, 'space', 'window', 'Next')
      const replacement = entry(manager, next, nextRuntime)
      await manager.connect(next, socket())
      assert.equal(replacement.clients.size, 1)
      assert.equal(previous.clients.size, 0)
    }
  })

test('failed connection cleanup retains configuration and releases the retirement gate', async (t) => {
  const store = new Store(':memory:'),
    manager = new TerminalManager({
      store,
      reads: new CompletionReads(store),
      normalSize: () => ({ cols: 80, rows: 24 }),
    })
  t.after(async () => {
    await manager.closeAll()
    store.close()
  })
  const key = setup(store)
  store.access.addSession('fixture')
  const app = testApp(store, {
    terminals: manager,
    closeConnection: async () => {
      throw new Error('Fixture cleanup failed')
    },
  })
  entry(manager, key)
  const response = await app.request(`http://localhost/api/connections/${connection.id}`, {
    method: 'DELETE',
    headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
  })
  assert.equal(response.status, 400)
  assert.deepEqual(store.get('connection', connection.id), connection)
  const replacement = entry(manager, key)
  await manager.connect(key, socket())
  assert.equal(replacement.clients.size, 1)
})

test('a failed endpoint change preserves the original terminal and draft', (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const terminalId = setup(store)
  store.contents.updateComposer({ terminalId }, 'draft')
  store.db.exec(
    "CREATE TRIGGER stop_cleanup BEFORE DELETE ON documents WHEN OLD.kind='composer' BEGIN SELECT RAISE(ABORT,'failed cleanup'); END",
  )
  assert.throws(
    () => store.saveRuntime({ ...runtime, herdrSocket: '/fixture/b.sock' }),
    /failed cleanup/,
  )
  assert.equal(store.requireRuntime(runtime.id).runtime.herdrSocket, runtime.herdrSocket)
  assert.equal(store.directory.idOf(runtime.id, 'window'), terminalId)
  assert.equal(store.contents.currentComposer({ terminalId }).content, 'draft')
})

test('existing transport identity must match the requested endpoint', async (t) => {
  const store = new Store(':memory:'),
    key = setup(store),
    manager = new TerminalManager({
      store,
      reads: new CompletionReads(store),
      normalSize: () => ({ cols: 80, rows: 24 }),
    }),
    terminal = entry(manager, key)
  t.after(async () => {
    await manager.closeAll()
    store.close()
  })
  store.saveConnection({ ...connection, name: 'Renamed' })
  await manager.connect(key, socket())
  assert.equal(terminal.clients.size, 1)
  store.saveRuntime({ ...runtime, herdrSocket: '/fixture/b.sock' })
  await assert.rejects(manager.connect(key, socket()), /Terminal not found/)
  assert.equal(terminal.clients.size, 1)
})

test('an attachment resolving during retirement never joins its waiting browser', async (t) => {
  const store = new Store(':memory:'),
    key = setup(store),
    manager = new TerminalManager({
      store,
      reads: new CompletionReads(store),
      normalSize: () => ({ cols: 80, rows: 24 }),
    }),
    terminal = entry(manager, key),
    ready = Promise.withResolvers<void>()
  t.after(async () => {
    await manager.closeAll()
    store.close()
  })
  t.after(() => ready.resolve())
  manager.entries.set(key, ready.promise.then(() => terminal) as never)
  const connecting = manager.connect(key, socket())
  const rejected = assert.rejects(connecting, /closing/)
  const retiring = manager.closeRuntime(runtime.id)
  ready.resolve()
  await Promise.all([rejected, retiring])
  assert.equal(terminal.closed, true)
  assert.equal(terminal.clients.size, 0)
  assert.equal(manager.entries.size, 0)
})
