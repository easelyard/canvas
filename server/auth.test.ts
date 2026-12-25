import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bearerToken, allowedOrigin, parseAllowedOrigins } from './auth.ts'
import { CanvasError } from '../cli/errors.ts'

test('bearer sessions and allowed origins have exact syntax and boundaries', () => {
  assert.equal(bearerToken('Bearer test_session-1'), 'test_session-1')
  for (const value of [
    undefined,
    'test',
    'Bearer ',
    'Bearer token extra',
    'Bearer token\n',
    'Basic token',
  ])
    assert.equal(bearerToken(value), '')
  const origins = parseAllowedOrigins(
    'https://canvas.example, http://localhost:3010,https://canvas.example',
  )
  assert.equal(origins.size, 2)
  for (const origin of ['https://canvas.example', 'http://localhost:3010', 'http://local.test'])
    assert(allowedOrigin(origin, 'http://local.test', origins))
  for (const origin of [
    'null',
    'https://canvas.example.evil.test',
    'https://canvas.example/',
    'https://canvas.example:123',
    'http://localhost:3011',
  ])
    assert.equal(allowedOrigin(origin, 'http://local.test', origins), false)
  for (const value of [
    'null',
    'file:///tmp',
    'https://user@canvas.example',
    'https://canvas.example/',
    'https://canvas.example/path',
    'not a url',
    'https://canvas.example:99999',
  ])
    assert.throws(() => parseAllowedOrigins(value), CanvasError, value)
})
