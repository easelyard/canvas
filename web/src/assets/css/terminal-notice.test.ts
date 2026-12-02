import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// A notice over a terminal (a copy notice, the recording cap, the automation pill) is one look in
// style.css, and one rule for presses: its words let them through to the terminal, its actions take
// them. A scoped rule in a component reaches the root of every child component too, so one there
// once turned the cap's and the pill's buttons dead; no component sets a notice's presses again.
const root = fileURLToPath(new URL('../..', import.meta.url))
const sheet = readFileSync(path.join(root, 'assets/css/style.css'), 'utf8')

test('a terminal notice lets presses through, and its actions take them', () => {
  assert.match(sheet, /\.terminal-notice \{\s*pointer-events: none;\s*\}/)
  assert.match(sheet, /\.terminal-notice :is\(button, a\) \{\s*pointer-events: auto;\s*\}/)
})

test('no component decides a terminal notice’s presses on its own', () => {
  for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.vue')) continue
    const styles = [...readFileSync(path.join(root, name), 'utf8').matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
      .map((match) => match[1]!)
      .join('\n')
    assert.doesNotMatch(
      styles,
      /\.terminal-notice[^{]*\{[^}]*pointer-events/,
      `${name}: a notice's presses follow style.css`,
    )
  }
})
