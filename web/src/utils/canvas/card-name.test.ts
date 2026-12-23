import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cardName } from './card-name.ts'

test('a terminal, a note and an Asset are called by their own names', () => {
  assert.equal(cardName({ data: { name: 'zsh' } }), 'zsh')
  assert.equal(cardName({ data: { title: 'Plan', content: '' } }), 'Plan')
  assert.equal(cardName({ data: { title: '', content: '' } }), undefined)
  assert.equal(cardName({ data: { asset: { name: 'report.pdf' } } }), 'report.pdf')
})
