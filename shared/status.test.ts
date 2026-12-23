import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregateStatus, herdrStatus } from './status.ts'

test('herdr status preserves completion and maps blocked panes to attention', () => {
  assert.equal(herdrStatus('done'), 'done')
  assert.equal(herdrStatus('blocked'), 'attention')
  assert.equal(herdrStatus('working'), 'working')
  assert.equal(herdrStatus('idle'), 'idle')
  assert.equal(herdrStatus('future-status'), 'unknown')
  assert.equal(herdrStatus(undefined), 'unknown')
  assert.equal(herdrStatus('error'), 'unknown', 'herdr does not report an error agent state')
})

test('the most urgent pane decides the window status, in any order', () => {
  const order = ['attention', 'done', 'working', 'idle', 'unknown'] as const
  for (const [index, status] of order.entries()) {
    assert.equal(aggregateStatus(order.slice(index)), status)
    assert.equal(aggregateStatus(order.slice(index).toReversed()), status)
  }
  assert.equal(aggregateStatus([]), 'unknown')
})
