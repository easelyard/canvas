import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApp } from './app.ts'
import { Store } from './state.ts'
import type { TerminalManager } from './terminals.ts'
import type { PanePoint, PaneRef } from '../shared/pane-context.ts'
import { testCanvasId } from './test-ids.ts'
import { createTestConnection, createTestRuntime } from './test-runtime.ts'

// A pane menu asks which pane is under a point of the layout it was painted with. That layout is
// the runtime's own token, minted afresh whenever the panes move, not a record anyone names: the
// route carries it to the runtime, which alone knows whether it is still the painted one.
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'canvas-pane-context-'))
  const store = new Store(join(directory, 'canvas.db'))
  t.after(async () => {
    store.close()
    await rm(directory, { recursive: true, force: true })
  })
  const connection = createTestConnection(store, { name: 'Connection', transport: 'connect' })
  const runtime = createTestRuntime(store, connection)
  const id = store.registerTerminal(runtime.id, 'space', 'window', 'Window')
  const asked: PanePoint[] = []
  const app = createApp(store, { username: 'fixture', passwordHash: 'unused' }, {
    notifications: { subscribe: () => ({ [Symbol.dispose]() {} }) },
    async paneContext(_id: string, point: PanePoint) {
      asked.push(point)
      return { bootId: 'boot', paneId: 'pane', name: '' }
    },
    async workingDirectory(_id: string, pane?: PaneRef) {
      return pane ? (pane.paneId === 'other' ? '/other' : undefined) : '/current'
    },
  } as unknown as TerminalManager)
  store.addSession('fixture')
  const ask = (layout: unknown) =>
    app.request(`http://localhost/api/terminals/${id}/pane-context`, {
      method: 'POST',
      headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
      body: JSON.stringify({ column: 2, row: 1, cols: 80, rows: 24, layout }),
    })
  return { ask, asked, app, id }
}

test('the directory menu uses the current or clicked pane and works without SSH', async (t) => {
  const { app, id } = await fixture(t)
  const read = (pane?: PaneRef) =>
    app.request(`http://localhost/api/terminals/${id}/working-directory`, {
      method: 'POST',
      headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pane }),
    })
  assert.deepEqual(await (await read()).json(), { path: '/current' })
  assert.deepEqual(await (await read({ paneId: 'other', bootId: 'boot' })).json(), {
    path: '/other',
  })
  assert.equal((await read({ paneId: 'gone', bootId: 'boot' })).status, 409)
})

test('a pane menu reaches the runtime with the layout token the runtime painted', async (t) => {
  const f = await fixture(t)
  // Both runtimes mint the token with randomUUID; whatever they mint is what comes back.
  const layout = randomUUID()
  const response = await f.ask(layout)
  assert.equal(response.status, 200, await response.clone().text())
  assert.deepEqual(await response.json(), { pane: { bootId: 'boot', paneId: 'pane', name: '' } })
  assert.equal(f.asked[0]?.layout, layout, 'the token is passed on unchanged')
})

test('a layout token is opaque: a record id is not required, only a bounded string', async (t) => {
  const f = await fixture(t)
  // A canvas-shaped token is just another opaque string; the runtime decides it is stale.
  assert.equal((await f.ask(testCanvasId())).status, 200)
  for (const layout of ['', 'x'.repeat(101), 42, null])
    assert.equal((await f.ask(layout)).status, 400, JSON.stringify(layout))
  assert.equal(f.asked.length, 1, 'a malformed request never reaches the runtime')
})
