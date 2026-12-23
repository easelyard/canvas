import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  runtimeDraftError,
  sessionError,
  socketError,
  type ConnectionDraft,
  type RuntimeDraft,
} from './runtime-draft.ts'

const local: ConnectionDraft = { name: 'Build box', transport: 'local' }
const ssh: ConnectionDraft = { name: 'Build box', transport: 'ssh', target: 'ssh://user@host' }
const core: RuntimeDraft = { name: 'Core', runtime: 'hc' }
const long = 'a'.repeat(101)

test('a complete draft may be sent', () => {
  const tui: RuntimeDraft = {
    name: ` ${'a'.repeat(100)} `,
    runtime: 'herdr',
    herdrSession: ' main ',
    herdrSocket: '/run/herdr.sock',
  }
  assert.equal(runtimeDraftError(local, [core, tui]), undefined)
  assert.equal(runtimeDraftError(ssh, []), undefined)
  assert.equal(runtimeDraftError({ name: 'Box', transport: 'connect' }, [core]), undefined)
})

test('the first broken rule in form order is reported with its field and runtime row', () => {
  const cases: [ConnectionDraft, RuntimeDraft[], object][] = [
    [
      { ...ssh, name: ' ', target: ' ' },
      [core],
      { field: 'connectionName', message: 'app.connectionNameRequired' },
    ],
    [{ ...local, name: long }, [core], { field: 'connectionName', message: 'app.runtimeNameLong' }],
    [{ ...ssh, target: ' ' }, [core], { field: 'target', message: 'app.sshRequired' }],
    [
      local,
      [core, { ...core, name: ' ' }],
      { field: 'runtimeName', runtime: 1, message: 'app.runtimeNameRequired' },
    ],
    [
      local,
      [{ ...core, name: long }],
      { field: 'runtimeName', runtime: 0, message: 'app.runtimeNameLong' },
    ],
    [
      local,
      [{ ...core, herdrSession: 'not a session', herdrSocket: 'relative.sock' }],
      { field: 'session', runtime: 0, message: 'app.sessionInvalid' },
    ],
    [
      local,
      [core, { ...core, herdrSocket: 'relative.sock' }],
      { field: 'socket', runtime: 1, message: 'app.socketInvalid' },
    ],
  ]
  for (const [connection, runtimes, problem] of cases)
    assert.deepEqual(runtimeDraftError(connection, runtimes), problem)
})

test('a session is optional and names no path', () => {
  for (const session of [undefined, '   ', 'main', 'a.b-c_d', 'a'.repeat(64)])
    assert.equal(sessionError(session), undefined, String(session))
  for (const session of ['.', '..', 'a b', 'a/b', 'a:b', 'a'.repeat(65)])
    assert.equal(sessionError(session), 'app.sessionInvalid', session)
})

test('a socket is optional and an absolute path or a named pipe', () => {
  for (const socket of [undefined, '   ', '/tmp/a b.sock', '\\\\.\\pipe\\canvas'])
    assert.equal(socketError(socket, 'hc'), undefined, String(socket))
  for (const socket of [
    'core.sock',
    './core.sock',
    'http://host/core.sock',
    '/' + 'a'.repeat(1000),
  ])
    assert.equal(socketError(socket, 'hc'), 'app.socketInvalid', socket)
  // herdr on Windows names its pipe by a marker file.
  const marker = 'C:\\Users\\User\\AppData\\Roaming\\herdr\\herdr.sock'
  assert.equal(socketError(marker, 'herdr'), undefined)
  assert.equal(socketError(marker, 'hc'), 'app.socketInvalid')
})
