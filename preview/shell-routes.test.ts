import test from 'node:test'
import assert from 'node:assert/strict'
import { ShellRoutes } from './shell-routes.ts'

test('a document keeps to the shell that served it while that shell lives', () => {
  const routes = new ShellRoutes()
  // A frame's first load names no client: every shell is asked, in the order listed.
  assert.deepEqual(routes.candidates('', ['a', 'b']), ['a', 'b'])
  routes.bind('page-1', 'b')
  assert.deepEqual(routes.candidates('page-1', ['a', 'b']), ['b', 'a'])
  // A document it opens, and the worker it starts, follow it.
  routes.bind('page-2', routes.candidates('page-1', ['a', 'b'])[0]!)
  assert.deepEqual(routes.candidates('page-2', ['a', 'b']), ['b', 'a'])
  // A shell's own requests go to itself.
  assert.deepEqual(routes.candidates('a', ['a', 'b']), ['a', 'b'])
  routes.bind('a', 'b')
  assert.deepEqual(routes.candidates('a', ['a', 'b']), ['a', 'b'])
})

test('a document whose shell is gone goes to any other, and gone clients are forgotten', () => {
  const routes = new ShellRoutes()
  routes.bind('page', 'b')
  assert.deepEqual(routes.candidates('page', ['a']), ['a'])
  routes.prune(new Set(['a', 'page']))
  routes.bind('other', 'a')
  routes.prune(new Set(['a', 'b', 'page']))
  assert.deepEqual(routes.candidates('page', ['a', 'b']), ['a', 'b'])
  assert.deepEqual(routes.candidates('other', ['a', 'b']), ['a', 'b'])
  assert.deepEqual(routes.candidates('page', []), [])
})
