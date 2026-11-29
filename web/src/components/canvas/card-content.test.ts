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

// Opening tags of a template, attribute values kept whole (they may hold `>` in `=>`).
function tags(source: string) {
  const template = source.slice(source.indexOf('<template'), source.lastIndexOf('</template>'))
  const found: string[] = []
  for (let at = template.indexOf('<'); at >= 0; at = template.indexOf('<', at + 1)) {
    if (!/[A-Za-z]/.test(template[at + 1] ?? '')) continue
    let quote = '',
      end = at + 1
    for (; end < template.length; end++) {
      const char = template[end]!
      if (quote) quote = char === quote ? '' : quote
      else if (char === '"' || char === "'") quote = char
      else if (char === '>') break
    }
    found.push(template.slice(at, end + 1))
  }
  return found
}

test('card controls take the canvas rule from v-card-control, not from hand wiring', () => {
  // The canvas markers and the stops that only matter on a card; the terminal's surface is the one
  // element that keeps its own, as its wheel goes to the program it runs.
  const marker =
    /\bclass="[^"]*\b(nodrag|nopan|nowheel)\b|@(mousedown|dblclick|wheel)\.stop\b|@pointerdown\.stop\.prevent/
  const handWired = components.flatMap(({ name, source }) =>
    tags(source)
      .filter((tag) => marker.test(tag) && !/\bterminal-host\b/.test(tag))
      .map((tag) => `${name}: ${tag.replace(/\s+/g, ' ').slice(0, 120)}`),
  )
  assert.deepEqual(handWired, [])
})
