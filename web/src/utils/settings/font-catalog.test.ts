import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FONT_CATALOG, fontChain, fontFeatures } from './font-catalog.ts'

test('all known fallback combinations use exact half-width advances; local fonts retain their own metrics', () => {
  for (const primary of FONT_CATALOG) {
    const resolved = fontChain({
      stack: [primary, ...FONT_CATALOG, { family: 'monospace' }],
      ligatures: false,
    })
    // Maple Mono NF CN and Maple Mono Normal NF CN share one cssFamily.
    assert.equal(resolved.length, 3)
    assert.equal(resolved[0]!.family, primary.cssFamily)
    assert.equal(resolved[0]!.bundled, primary)
    for (const font of resolved.filter((font) => font.bundled)) {
      const scale = font.sizeAdjust ? Number.parseFloat(font.sizeAdjust) / 100 : 1
      assert(Math.abs(font.bundled!.latinAdvance * scale - primary.latinAdvance) < 1e-12)
    }
  }
  const local = fontChain({ stack: [{ family: 'Local Font' }, ...FONT_CATALOG], ligatures: false })
  assert(local.every((font) => font.sizeAdjust === undefined))
  assert.equal(local[0]!.family, 'Local Font')
})

test('Maple and Maple Normal share cssFamily and faces; Normal selects its design with features', () => {
  const maple = FONT_CATALOG.find((font) => font.family === 'Maple Mono NF CN')!
  const normal = FONT_CATALOG.find((font) => font.family === 'Maple Mono Normal NF CN')!
  assert.equal(normal.cssFamily, maple.cssFamily)
  assert.deepEqual(normal.faces, maple.faces)
  assert.equal(maple.faces.length, 4)
  assert(maple.faces.every((face) => face.bytes > 0))
  assert.equal(maple.features, undefined)
  assert.equal(
    normal.features,
    '"cv01" 1, "cv02" 1, "cv61" 1, "cv62" 1, "cv33" 1, "cv34" 1, "cv35" 1, "cv36" 1',
  )
  assert.equal(
    fontFeatures(false, normal.features),
    `"calt" 0, "liga" 0, "dlig" 0, ${normal.features}`,
  )
  assert.equal(fontFeatures(true), '"calt" 1, "liga" 1')
})
