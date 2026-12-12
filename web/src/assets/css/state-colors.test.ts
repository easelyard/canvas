import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// A state's colour eases in one place (card-presentation.css), so a card's frame, header and title
// change together and the dots and minimap follow at the same pace. A transition of its own on any
// of these elements would replace that rule for the element and set it apart again.
const connection = fileURLToPath(new URL('../..', import.meta.url))
const owner = 'assets/css/card-presentation.css'
const eased =
  /\.(?:terminal-card|note-card|file-card|terminal-header|note-header|file-header|terminal-name|note-title|file-title|terminal-live-title|program-dot)\b|\.vue-flow__minimap-node\b/

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name)
    return statSync(file).isDirectory() ? files(file) : /\.(css|vue)$/.test(name) ? [file] : []
  })
}
const relative = (file: string) => path.relative(connection, file).split(path.sep).join('/')
/** A stylesheet, or the style blocks of a component. */
const styles = (file: string) => {
  const text = readFileSync(file, 'utf8')
  return file.endsWith('.vue')
    ? [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((block) => block[1]).join('\n')
    : text
}

/** Each rule's selector with the declarations directly inside it. */
function rules(css: string) {
  const found: { selector: string; body: string }[] = []
  for (const match of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g))
    found.push({ selector: match[1]!.trim(), body: match[2]! })
  return found
}

test('state colours ease only through the shared rule', () => {
  const elsewhere = files(connection)
    .filter((file) => relative(file) !== owner)
    .flatMap((file) =>
      rules(styles(file))
        .filter(({ selector, body }) => eased.test(selector) && /\btransition\b/.test(body))
        .map(({ selector }) => `${relative(file)}: ${selector}`),
    )
  assert.deepEqual(elsewhere, [])
})

test('the shared rule eases the frame, header, title, dots and minimap in one duration', () => {
  const shared = rules(styles(path.join(connection, owner)))
  const easing = (pattern: RegExp) =>
    shared.find(({ selector, body }) => pattern.test(selector) && /\btransition/.test(body))?.body
  for (const pattern of [
    /\.terminal-card\b/,
    /\.note-header\b/,
    /\.file-title\b/,
    /\.program-dot\b/,
    /\.vue-flow__minimap-node\b/,
  ]) {
    const body = easing(pattern)
    assert(body, `${pattern} eases`)
    assert.match(body, /var\(--duration\)/, `${pattern} uses the shared duration`)
  }
})
