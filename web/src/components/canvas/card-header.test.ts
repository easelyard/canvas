import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Every header lays itself out, pads the status bar and avoids the camera through CardHeader, and
// decides which shortcuts show through useHeaderCapacity. Headers that did this each their own way
// disagreed about what a touch header shows, so these tests fail any copy of either.
const root = fileURLToPath(new URL('../..', import.meta.url))
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => /\.(vue|ts|css)$/.test(name) && !name.endsWith('.test.ts'))
  .map((name) => ({
    name: name.split(path.sep).join('/'),
    source: readFileSync(path.join(root, name), 'utf8'),
  }))
const using = (pattern: RegExp, allowed: string[]) =>
  sources
    .filter(({ name, source }) => pattern.test(source) && !allowed.includes(name))
    .map(({ name }) => name)

test('only CardHeader lays a header around the camera', () => {
  // The settings choose the camera's place and width; diagnostics report them.
  assert.deepEqual(
    using(/\bcutout(?:Position|Width)\b/, [
      'components/canvas/CardHeader.vue',
      'composables/display-cutout.ts',
      'components/settings/SettingsDialog.vue',
      'composables/settings/viewport-diagnostics.ts',
    ]),
    [],
  )
  // The header classes and variable each card used to lay out around the camera by hand.
  assert.deepEqual(using(/\bcutout-(?:header|title|actions|status|space)\b|--cutout-width/, []), [])
})

test('only useHeaderCapacity decides which shortcuts a header shows', () => {
  assert.deepEqual(
    using(/\bheaderShortcuts\b/, ['utils/header-capacity.ts', 'composables/header-capacity.ts']),
    [],
  )
  assert.deepEqual(using(/--header-actions-width|round\(down,\s*50cqw/, []), [])
})
