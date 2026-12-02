import test from 'node:test'
import assert from 'node:assert/strict'
import { castHeader } from './cast.ts'

test("a recording's header says its format and the terminal it starts in", () => {
  assert.deepEqual(castHeader('{"version":2,"width":80,"height":24}\n[0.1,"o","x"]\n'), {
    cols: 80,
    rows: 24,
  })
  assert.deepEqual(castHeader('{"version":3,"term":{"cols":120,"rows":40}}\n[0.1,"o","x"]'), {
    cols: 120,
    rows: 40,
  })
  assert.deepEqual(castHeader('{"version":3,"term":{"cols":120,"rows":40}}'), {
    cols: 120,
    rows: 40,
  })
  // A recording that does not say its size still plays; it only cannot size its preview.
  assert.deepEqual(castHeader('{"version":3}\n'), {})
  assert.deepEqual(castHeader('{"version":2,"width":0,"height":24}\n'), {})
  assert.equal(castHeader('{"version":1}\n'), undefined)
  assert.equal(castHeader('not json\n'), undefined)
  assert.equal(castHeader('null\n'), undefined)
})
