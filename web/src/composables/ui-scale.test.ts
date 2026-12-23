import test from 'node:test'
import assert from 'node:assert/strict'
import { readUiScale } from './ui-scale.ts'

test('a stored UI scale is used within its range; anything else is 100%', () => {
  for (const value of [75, 110, 150]) assert.equal(readUiScale(String(value)), value)
  for (const value of ['', 'garbage', '125px', 'null', '"125"', '{}', '1e999', '74', '151'])
    assert.equal(readUiScale(value), 100, value)
})
