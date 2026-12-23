import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connectionProblems, runtimeProblems } from './connection-draft.ts'

test('a connection needs a name, and an address only over SSH', () => {
  const none = { name: undefined, target: undefined }
  assert.deepEqual(connectionProblems({ name: 'Box', transport: 'local' }), none)
  assert.deepEqual(connectionProblems({ name: 'Box', transport: 'connect', target: ' ' }), none)
  assert.deepEqual(
    connectionProblems({ name: 'Box', transport: 'ssh', target: 'ssh://user@host' }),
    none,
  )
  assert.deepEqual(connectionProblems({ name: ' ', transport: 'ssh', target: ' ' }), {
    name: 'app.connectionNameRequired',
    target: 'app.sshRequired',
  })
})

test('a runtime needs a name; its session is optional and names no path', () => {
  assert.equal(runtimeProblems({ name: ' ', runtime: 'hc' }).name, 'app.runtimeNameRequired')
  const problem = (herdrSession?: string) =>
    runtimeProblems({ name: 'Core', runtime: 'hc', herdrSession }).herdrSession
  for (const session of [undefined, '   ', ' main ', 'a.b-c_d', 'a'.repeat(64)])
    assert.equal(problem(session), undefined, String(session))
  for (const session of ['.', '..', 'a b', 'a/b', 'a:b', 'a'.repeat(65)])
    assert.equal(problem(session), 'app.sessionInvalid', session)
})

test('a socket is optional and an absolute path or a named pipe', () => {
  const problem = (herdrSocket?: string, runtime: 'hc' | 'herdr' = 'hc') =>
    runtimeProblems({ name: 'Core', runtime, herdrSocket }).herdrSocket
  for (const socket of [undefined, '   ', '/tmp/a b.sock', '\\\\.\\pipe\\canvas'])
    assert.equal(problem(socket), undefined, String(socket))
  for (const socket of [
    'core.sock',
    './core.sock',
    'http://host/core.sock',
    '/' + 'a'.repeat(1000),
  ])
    assert.equal(problem(socket), 'app.socketInvalid', socket)
  // herdr on Windows names its pipe by a marker file.
  const marker = 'C:\\Users\\User\\AppData\\Roaming\\herdr\\herdr.sock'
  assert.equal(problem(marker, 'herdr'), undefined)
  assert.equal(problem(marker), 'app.socketInvalid')
})
