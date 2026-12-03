import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { idDigits, idKinds, idPattern, isId, newId, parseId, type IdKind } from './ids.ts'

const kinds = Object.keys(idKinds) as IdKind[]

test('every kind has its own sixteen-character id', () => {
  for (const kind of kinds) {
    const id = newId(kind, randomBytes(idDigits))
    assert.equal(id.length, 16)
    assert.equal(id.slice(0, 4), `cv${idKinds[kind]}_`)
    assert.match(id, idPattern(kind))
    assert.ok(isId(kind, id))
  }
})

test('a kind never accepts another kind', () => {
  for (const kind of kinds)
    for (const other of kinds) {
      if (kind === other) continue
      const id = newId(other, randomBytes(idDigits))
      assert.equal(isId(kind, id), false, `${other} as ${kind}`)
      assert.equal(parseId(kind, id), undefined)
    }
})

test('random digits are evenly drawn and repeat-worthy', () => {
  const seen = new Set<string>()
  for (let index = 0; index < 1000; index++) {
    const id = newId('terminal', randomBytes(idDigits))
    assert.match(id, idPattern('terminal'))
    seen.add(id)
  }
  assert.equal(seen.size, 1000)
})

test('a written id reads back in any case, with I, L and O read as digits', () => {
  assert.equal(parseId('session', 'CVS_7K3Q9M2XFDAB'), 'cvs_7k3q9m2xfdab')
  assert.equal(parseId('session', 'cvs_7k3q9m2xfdab'), 'cvs_7k3q9m2xfdab')
  assert.equal(parseId('asset', '  CVA_OOOOOOOOOOOO '), 'cva_000000000000')
  assert.equal(parseId('asset', 'cva_111111111111'), 'cva_111111111111')
  assert.equal(parseId('asset', 'cva_iiiiiiiiiiii'), 'cva_111111111111')
})

test('anything else is no id', () => {
  for (const text of [
    '',
    'cvs_',
    'cvs_short',
    'cvs_7k3q9m2xfdabx',
    'as_7k3q9m2xf',
    'cvs_7k3q9m2xfdau',
    'cvs 7k3q9m2xfdab',
    'CVS-7K3Q9M2XFDAB',
  ])
    assert.equal(parseId('session', text), undefined, text)
})
