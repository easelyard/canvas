import { test } from 'node:test'
import assert from 'node:assert/strict'
import { learnState } from './known-state.ts'

test('a snapshot from before an answered write is refused, one of a restarted server is not', () => {
  assert(learnState({ instanceId: 'a', revision: 3 }), 'a snapshot')
  assert(learnState({ instanceId: 'a', revision: 5 }), 'the answer to a write')
  assert(!learnState({ instanceId: 'a', revision: 4 }), 'a snapshot made before that write')
  assert(learnState({ instanceId: 'a', revision: 5 }), 'one that shows it')
  assert(learnState({ instanceId: 'b', revision: 1 }), 'the server restarted')
})
