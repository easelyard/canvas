import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cardName } from './card-name.ts'

const name = (type: string, data: object) =>
  cardName({ type, data } as Parameters<typeof cardName>[0])

test('a terminal, a note and an Asset are called by their own names', () => {
  assert.equal(name('terminal', { name: 'zsh' }), 'zsh')
  assert.equal(name('note', { title: 'Plan' }), 'Plan')
  assert.equal(name('note', { title: '' }), undefined)
  assert.equal(name('asset', { asset: { name: 'report.pdf' } }), 'report.pdf')
})
