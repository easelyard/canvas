import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// A person's click or keyboard activation reads an Asset; what is on screen never does. These
// guards keep read state from being derived again from a fold, a mount or an update: every surface
// marks through useAssetRead, from the activation itself.

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (name: string) => readFileSync(path.join(root, name), 'utf8')
const surfaces = [
  'components/files/AssetTimeline.vue',
  'components/files/AssetNode.vue',
  'components/files/AssetFileTree.vue',
]

test('a fold is read from the person toggling it, never from its state', () => {
  const tree = read('components/files/AssetFileTree.vue')
  assert.doesNotMatch(tree, /watch\(\s*open/u, 'no read is derived from the fold state')
  assert.match(
    tree,
    /set: \(open: string\[\]\) =>[\s\S]{0,400}?read\(/u,
    'the keyboard path that toggles a fold reads the Asset',
  )
})

test('a surface reads an Asset only through useAssetRead', () => {
  for (const name of surfaces) {
    const text = read(name)
    assert.doesNotMatch(text, /\breadAsset\b/u, `${name}: call useAssetRead instead`)
    assert.match(text, /useAssetRead/u, `${name}: the shared read rule is used`)
  }
})

test('a click anywhere on an Asset reads it, before its controls see the click', () => {
  for (const name of surfaces) {
    assert.match(
      read(name),
      /@click\.capture="read\(/u,
      `${name}: a click on the Asset itself reads it`,
    )
  }
})
