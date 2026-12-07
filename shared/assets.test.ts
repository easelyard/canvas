import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assetDefaultName, assetFolder, assetNameValue, MAX_ASSET_NAME } from './assets.ts'

test('a name is the Asset’s title: trimmed, short enough, never a path or hidden', () => {
  assert.equal(assetNameValue('  Landing page  '), 'Landing page')
  assert.equal(assetNameValue('a'), 'a')
  assert.equal(assetNameValue('x'.repeat(MAX_ASSET_NAME)), 'x'.repeat(MAX_ASSET_NAME))
  for (const value of [
    '',
    '   ',
    'x'.repeat(MAX_ASSET_NAME + 1),
    '.hidden',
    'a/b',
    'line\nbreak',
    '\u0000',
    42,
    undefined,
  ])
    assert.equal(assetNameValue(value), undefined, JSON.stringify(value))
})

test('an unnamed Asset takes the folder its files are in, else its first file', () => {
  const files = (paths: string[]) => paths.map((path) => ({ path }))
  assert.equal(assetDefaultName(files(['site/index.html', 'site/img/a.png'])), 'site')
  assert.equal(assetDefaultName(files(['notes.md'])), 'notes.md')
  assert.equal(assetDefaultName(files(['a.png', 'b.png'])), 'a.png')
  assert.equal(assetDefaultName([]), 'Asset')
})

test('the one folder every file is in is what a card may merge', () => {
  const files = (paths: string[]) => paths.map((path) => ({ path }))
  assert.equal(assetFolder(files(['site/a', 'site/b/c'])), 'site')
  assert.equal(assetFolder(files(['a', 'b'])), undefined)
  assert.equal(assetFolder(files(['a/x', 'b/y'])), undefined)
})
