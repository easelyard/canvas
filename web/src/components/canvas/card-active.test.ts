import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

// A card is active while focus is anywhere in it, popups it opened included, and a press makes it
// active: two rules kept in one place each (card-focus.ts), reached through one shell (CanvasCard).
// Cards and controls that listed the parts whose focus or press counts were wrong for every part
// added later, so these tests read every component and stylesheet for a rule of another making.
const root = path.resolve(import.meta.dirname, '../..')
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => /\.(vue|css|ts)$/.test(name) && !name.endsWith('.test.ts'))
  .map((name) => ({ name, text: readFileSync(path.join(root, name), 'utf8') }))
const using = (pattern: RegExp) =>
  sources.filter(({ text }) => pattern.test(text)).map(({ name }) => path.basename(name))

test('the shell alone marks a card as active, by useCardActive', () => {
  assert.deepEqual(using(/'card-active'\s*:/), ['CanvasCard.vue'])
  assert.deepEqual(using(/= useCardActive\(/), ['CanvasCard.vue'])
  assert.deepEqual(using(/<CanvasCard\b/).sort(), [
    'AssetNode.vue',
    'NoteNode.vue',
    'TerminalNode.vue',
  ])
})

test('nothing shows a card as active by a rule of its own', () => {
  // focus-within on a card misses its popups.
  assert.deepEqual(using(/(canvas|terminal|note|file)-card[^{]*:focus-within/), [])
})
