import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  connectionNameError,
  runtimeDraftError,
  runtimeNameError,
  sessionError,
  socketError,
  type ConnectionDraft,
  type RuntimeDraft,
} from './runtime-draft.ts'

const connection: ConnectionDraft = { name: 'Build box', transport: 'local' }
const core: RuntimeDraft = { name: 'Core', runtime: 'hc' }

test('a complete draft may be sent', () => {
  assert.equal(runtimeDraftError(connection, []), undefined)
  assert.equal(
    runtimeDraftError(connection, [
      core,
      { name: 'TUI', runtime: 'herdr', herdrSession: 'main', herdrSocket: '/run/herdr.sock' },
    ]),
    undefined,
  )
  assert.equal(
    runtimeDraftError({ name: 'Box', transport: 'ssh', target: 'ssh://user@host' }, []),
    undefined,
  )
  assert.equal(
    runtimeDraftError({ name: 'Box', transport: 'connect', target: '' }, [core]),
    undefined,
    'a transport without an address needs no target',
  )
})

test('the connection name is required and at most 100 characters after trimming', () => {
  for (const name of ['', '   '])
    assert.deepEqual(runtimeDraftError({ ...connection, name }, []), {
      field: 'connectionName',
      message: 'app.connectionNameRequired',
    })
  assert.equal(connectionNameError('a'.repeat(100)), undefined)
  assert.equal(connectionNameError(`  ${'a'.repeat(100)}  `), undefined)
  assert.equal(connectionNameError('a'.repeat(101)), 'app.runtimeNameLong')
  assert.deepEqual(runtimeDraftError({ ...connection, name: 'a'.repeat(101) }, [core]), {
    field: 'connectionName',
    message: 'app.runtimeNameLong',
  })
})

test('SSH needs an address, and the connection name is checked before it', () => {
  const ssh: ConnectionDraft = { name: 'Build box', transport: 'ssh' }
  assert.deepEqual(runtimeDraftError(ssh, [core]), { field: 'target', message: 'app.sshRequired' })
  assert.equal(runtimeDraftError({ ...ssh, target: '   ' }, [core])!.field, 'target')
  assert.deepEqual(runtimeDraftError({ ...ssh, name: '' }, [core]), {
    field: 'connectionName',
    message: 'app.connectionNameRequired',
  })
})

test('every runtime name is required and at most 100 characters, reported by row', () => {
  assert.deepEqual(runtimeDraftError(connection, [core, { name: ' ', runtime: 'herdr' }]), {
    field: 'runtimeName',
    runtime: 1,
    message: 'app.runtimeNameRequired',
  })
  assert.equal(runtimeNameError('a'.repeat(101)), 'app.runtimeNameLong')
  assert.equal(runtimeNameError('a'.repeat(100)), undefined)
  assert.equal(runtimeNameError(` ${'a'.repeat(100)} `), undefined)
  assert.deepEqual(runtimeDraftError(connection, [{ name: 'a'.repeat(101), runtime: 'hc' }]), {
    field: 'runtimeName',
    runtime: 0,
    message: 'app.runtimeNameLong',
  })
  assert.deepEqual(runtimeDraftError(connection, [core, { name: '', runtime: 'herdr' }]), {
    field: 'runtimeName',
    runtime: 1,
    message: 'app.runtimeNameRequired',
  })
})

test('a session is optional, but must match the server rule when present', () => {
  for (const session of [undefined, '', '   ']) assert.equal(sessionError(session), undefined)
  for (const session of ['main', 'a.b-c_d', 'A9', 'a'.repeat(64)])
    assert.equal(sessionError(session), undefined)
  for (const session of ['.', '..', 'a b', 'a/b', 'a'.repeat(65), 'a:b'])
    assert.equal(sessionError(session), 'app.sessionInvalid')
  assert.deepEqual(runtimeDraftError(connection, [{ ...core, herdrSession: ' not a session ' }]), {
    field: 'session',
    runtime: 0,
    message: 'app.sessionInvalid',
  })
  assert.equal(
    runtimeDraftError(connection, [{ ...core, herdrSession: ` ${'a'.repeat(64)} ` }]),
    undefined,
    'the editor validates the trimmed value the server stores',
  )
})

test('a socket is optional, but must be an absolute path or a named pipe when present', () => {
  for (const socket of [undefined, '', '   ']) assert.equal(socketError(socket, 'hc'), undefined)
  for (const socket of ['/run/core.sock', '/tmp/a b.sock', '\\\\.\\pipe\\canvas'])
    assert.equal(socketError(socket, 'hc'), undefined)
  const marker = 'C:\\Users\\User\\AppData\\Roaming\\herdr\\herdr.sock'
  assert.equal(socketError(marker, 'herdr'), undefined)
  assert.equal(socketError(marker, 'hc'), 'app.socketInvalid')
  for (const socket of [
    'core.sock',
    './core.sock',
    'http://host/core.sock',
    '/' + 'a'.repeat(1000),
  ])
    assert.equal(socketError(socket, 'hc'), 'app.socketInvalid')
  assert.deepEqual(runtimeDraftError(connection, [{ ...core, herdrSocket: 'relative.sock' }]), {
    field: 'socket',
    runtime: 0,
    message: 'app.socketInvalid',
  })
})

test('the first problem in form order is the one Save acts on', () => {
  const problems: RuntimeDraft[] = [
    { name: 'Core', runtime: 'hc', herdrSession: 'bad session', herdrSocket: 'relative.sock' },
  ]
  assert.deepEqual(
    runtimeDraftError(connection, problems)!.field,
    'session',
    'name, then session, then socket',
  )
  assert.deepEqual(
    runtimeDraftError(connection, [core, { name: 'TUI', runtime: 'herdr', herdrSocket: 'x' }]),
    { field: 'socket', runtime: 1, message: 'app.socketInvalid' },
  )
})
