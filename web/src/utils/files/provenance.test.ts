import test from 'node:test'
import assert from 'node:assert/strict'
import { namesBeside, provenanceIcons, provenanceNames } from './provenance.ts'
import { provenanceKinds } from '../../../../shared/assets.ts'

test('every kind of write has its own icon', () => {
  const icons = provenanceKinds.map((kind) => provenanceIcons[kind])
  assert(icons.every(Boolean))
  assert.equal(new Set(icons).size, provenanceKinds.length)
})

test('names read as a place does, connection then window', () => {
  assert.equal(provenanceNames({ connection: 'prod', window: 'build' }), 'prod › build')
  assert.equal(provenanceNames({ connection: 'prod' }), 'prod')
  assert.equal(provenanceNames({}), '')
})

test('beside a place, names are said only when the place does not say them', () => {
  const pushed = { kind: 'cli' as const, connection: 'prod', window: 'build', path: '/srv/a' }
  assert.equal(namesBeside(pushed, { connection: 'prod', window: 'build' }), '')
  // The window closed or the Asset moved: the place says less, or something else.
  assert.equal(namesBeside(pushed, { connection: 'prod' }), 'prod › build')
  assert.equal(namesBeside(pushed, { connection: 'prod', window: 'deploy' }), 'prod › build')
  // No place to compare with: a removed connection, or none.
  assert.equal(namesBeside(pushed), 'prod › build')
  // An upload names nothing.
  assert.equal(namesBeside({ kind: 'upload' }, { connection: 'prod', window: 'build' }), '')
})
