import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compatibility } from './compatibility.ts'

test('web and server accept patches, warn across minors and reject other majors', () => {
  for (const [left, right, verdict] of [
    ['1.2.3', '1.2.3', 'compatible'],
    ['1.2.3', '1.2.14', 'compatible'],
    ['1.2.3', '1.12.3', 'warning'],
    ['1.0.0', '0.10.0', 'incompatible'],
    ['1.2.3', '2.2.3', 'incompatible'],
    ['1.2.3', 'invalid', 'incompatible'],
    ['1.2.3', 'development', 'compatible'],
  ] as const) {
    assert.equal(compatibility(left, right), verdict)
    assert.equal(compatibility(right, left), verdict)
  }
})
