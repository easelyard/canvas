import assert from 'node:assert/strict'
import test from 'node:test'
import {
  cachedTerminalView,
  clearClosedViews,
  disposeSession,
  forgetClosedViews,
  rememberClosedView,
  sessions,
  type Session,
} from './terminal-session.ts'

const session = (terminalId: string, runtimeId = 'one', called?: string[]) => {
  const record = (name: string) => () => called?.push(name)
  return {
    target: { runtimeId, terminalId },
    lastName: 'shell',
    surface: { remove: record('surface') },
    uploads: { cancel: record('uploads') },
    touch: { dispose: record('touch') },
    touchpad: { dispose: record('touchpad') },
    mouse: { dispose: record('mouse') },
    reconnect: { pause: record('reconnect') },
    clipboard: { dispose: record('clipboard') },
    painter: { dispose: record('painter') },
  } as unknown as Session
}

test('a closed terminal keeps its name for its card until a new one takes its place', (t) => {
  t.after(() => {
    sessions.clear()
    clearClosedViews()
  })
  const one = session('terminal-1')
  sessions.set('terminal-1', one)
  assert.deepEqual(cachedTerminalView('terminal-1'), { name: 'shell' })
  sessions.delete('terminal-1')
  rememberClosedView(one)
  assert.deepEqual(cachedTerminalView('terminal-1'), { name: 'shell' })
  const again = session('terminal-1')
  again.lastName = 'renamed'
  sessions.set('terminal-1', again)
  assert.deepEqual(cachedTerminalView('terminal-1'), { name: 'renamed' })
  sessions.delete('terminal-1')
  assert.deepEqual(cachedTerminalView('terminal-1'), { name: 'shell' })
})

test('connections that changed or are gone forget the names of closed terminals', (t) => {
  t.after(() => clearClosedViews())
  rememberClosedView(session('kept', 'one'))
  rememberClosedView(session('changed', 'two'))
  rememberClosedView(session('gone', 'three'))
  forgetClosedViews(new Set(['one', 'two']), ['two'])
  assert.ok(cachedTerminalView('kept'))
  assert.equal(cachedTerminalView('changed'), undefined)
  assert.equal(cachedTerminalView('gone'), undefined)
})

test('disposing a session releases its screen, devices and connection', () => {
  const called: string[] = []
  const one = session('terminal-2', 'one', called)
  one.fileRead = new AbortController()
  one.host = {} as HTMLElement
  disposeSession(one)
  assert.equal(one.host, undefined)
  assert.equal(one.fileRead.signal.aborted, true)
  assert.deepEqual(called.sort(), [
    'clipboard',
    'mouse',
    'painter',
    'reconnect',
    'surface',
    'touch',
    'touchpad',
    'uploads',
  ])
})
