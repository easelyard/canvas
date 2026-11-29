import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Every card body follows the one content rule through CardContent: picked by a click inside or
// through its layer, the wheel and keys its own only then. Bodies wired by hand drifted apart and
// lost scrolling more than once. The terminal's surface is the one exception: the canvas sends its
// wheel to the program it runs.
const root = fileURLToPath(new URL('../..', import.meta.url))
const components = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.vue') && path.basename(name) !== 'CardContent.vue')
  .map((name) => ({ name, source: readFileSync(path.join(root, name), 'utf8') }))

test('card bodies come from CardContent, not from hand wiring', () => {
  const handWired = components.flatMap(({ name, source }) =>
    [...source.matchAll(/class="([^"]*\bcard-content\b[^"]*)"/g)]
      .map((match) => match[1]!)
      .filter((classes) => !classes.split(/\s+/).includes('terminal-host'))
      .map((classes) => `${name}: ${classes}`),
  )
  assert.deepEqual(handWired, [])
})

test('only CardContent picks content and draws the picking layer', () => {
  const offending = components
    .filter(({ source }) =>
      /useCardContentFocus|card-content-activate|data-content-active="(?!inputFocused)/.test(
        source,
      ),
    )
    .map(({ name }) => name)
  assert.deepEqual(offending, [])
})
