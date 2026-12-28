import test from 'node:test'
import assert from 'node:assert/strict'
import { CanvasError } from '../cli/errors.ts'
import { authority, listenPort } from './listen.ts'

test('CANVAS_PORT must be a port from 1 to 65535', () => {
  assert.equal(listenPort(undefined), 3010)
  assert.equal(listenPort('8080'), 8080)
  for (const value of ['', '0', '65536', '1.5', 'abc', '-1'])
    assert.throws(() => listenPort(value), CanvasError, value)
})

test('an IPv6 address is bracketed in an authority', () => {
  assert.equal(authority('::1', 3010), '[::1]:3010')
  assert.equal(authority('127.0.0.1', 3010), '127.0.0.1:3010')
})
