import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import WebSocket from 'ws'
import { CONNECT_PATH } from '../shared/connect.ts'
import type { Connection } from './model.ts'
import { Store } from './state.ts'
import { testConnectionId } from './test-ids.ts'
import { serveMachine } from './test-machine-endpoint.ts'

const connection: Connection = { id: testConnectionId(), name: 'Alpha', transport: 'local' }

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-machine-sockets-'))
  const store = new Store(join(root, 'canvas.db'))
  store.saveConnection(connection)
  const machine = await serveMachine({
    root,
    config: join(root, 'config'),
    store,
    connection,
    // Answers with whose command it was given.
    commands: { serve: (from, socket) => void socket.end(from.id) },
  })
  t.after(async () => {
    await machine.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  /** Dials, sends the frames, and collects what is answered. */
  const dial = async (...frames: unknown[]) => {
    const ws = new WebSocket(`ws+unix:${machine.endpoint}:${CONNECT_PATH}`)
    const answers: string[] = []
    ws.on('message', (data) => answers.push(data.toString()))
    const closed = once(ws, 'close') as Promise<[number, Buffer]>
    await once(ws, 'open')
    for (const frame of frames) ws.send(JSON.stringify(frame))
    return { ws, answers, closed }
  }
  const auth = { type: 'auth', token: machine.token }
  return { machine, dial, auth }
}
const build = { version: '0.0.0', hash: '' }

test('a machine says nothing before its token, and then only what a machine says', async (t) => {
  const { dial, auth } = await fixture(t)
  const refusal = async (...frames: unknown[]) => {
    const { closed, answers } = await dial(...frames)
    const [code, reason] = await closed
    assert.deepEqual([code, answers], [1008, []])
    return reason.toString()
  }
  const hello = { type: 'hello', role: 'command', build }
  assert.equal(await refusal(hello), 'Authentication required')
  assert.equal(await refusal(null), 'Authentication required')
  assert.equal(await refusal({ type: 'auth', token: 'another' }), 'Connection token rejected')
  assert.equal(await refusal(auth, auth), 'Authentication required')
  assert.equal(await refusal(auth, { type: 'stream', id: 'never-asked' }), 'Stream rejected')
  assert.equal(await refusal(auth, { ...hello, role: 'other' }), 'Invalid hello')
  assert.equal(await refusal(auth, { ...hello, build: undefined }), 'Invalid hello')
})

test('a machine too slow to sign in is let go to try again, not refused', async (t) => {
  const { dial } = await fixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { closed } = await dial()
  t.mock.timers.tick(5_000)
  const [code, reason] = await closed
  assert.deepEqual([code, reason.toString()], [1013, 'Sign-in timed out'])
})

test("a command is served as its token's connection, once the machine was answered", async (t) => {
  const { dial, auth } = await fixture(t)
  const { answers, closed } = await dial(auth, { type: 'hello', role: 'command', build })
  await closed
  const [ready, command] = answers
  assert.deepEqual(JSON.parse(ready!).connection, { id: connection.id, name: connection.name })
  assert.equal(command, connection.id)
})

test('another build is offered the one this server ships', async (t) => {
  const { dial, auth } = await fixture(t)
  const other = { version: '0.0.0', hash: 'another' }
  const { ws, answers } = await dial(auth, { type: 'hello', role: 'foreground', build: other })
  while (answers.length < 2) await once(ws, 'message')
  assert.equal(JSON.parse(answers[0]!).type, 'upgrade')
  assert.deepEqual(JSON.parse(answers[1]!).stream, { kind: 'bundle' })
})

test('closing a connection ends its links, those still signing in included', async (t) => {
  const { machine, dial, auth } = await fixture(t)
  const foreground = await dial(auth, { type: 'hello', role: 'foreground', build })
  await once(foreground.ws, 'message')
  const waiting = await dial(auth)
  const stranger = await dial()
  await new Promise((resolve) => waiting.ws.ping(undefined, undefined, resolve))
  await once(waiting.ws, 'pong')
  machine.machines.closeConnection(connection.id)
  await Promise.all([foreground.closed, waiting.closed])
  assert.equal(stranger.ws.readyState, WebSocket.OPEN)
})
