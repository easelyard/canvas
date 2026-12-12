import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// A card is active while focus is anywhere in it, popups it opened included: one rule, kept in
// useCardActive. Each card once listed the parts whose focus counted (its terminal's input, its
// editor, its file), and every part added later (a composer, an Assets panel, a header button a
// closed menu gave focus back to) left the card looking inactive while the user worked in it.
// These tests read every component and stylesheet for a card active state of another making.
const root = fileURLToPath(new URL('../..', import.meta.url))
const connections = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => /\.(vue|css)$/.test(name))
  .map((name) => ({ name, connection: readFileSync(path.join(root, name), 'utf8') }))

test('every card is active by useCardActive alone', () => {
  const cards = connections.filter(({ connection }) => /'card-active'\s*:/.test(connection))
  assert.ok(cards.length >= 3, 'the terminal, note and Asset cards mark it')
  for (const { name, connection } of cards) {
    const bound = [...connection.matchAll(/'card-active'\s*:\s*([^,\n}]+)/g)].map((m) =>
      m[1]!.trim(),
    )
    for (const expression of bound) {
      assert.match(expression, /^\w+$/, `${name}: 'card-active' is one value, not a list of parts`)
      assert.match(
        connection,
        new RegExp(`const ${expression} = useCardActive\\(`),
        `${name}: 'card-active' comes from useCardActive`,
      )
    }
  }
})

test('nothing shows a card as active by a rule of its own', () => {
  for (const { name, connection } of connections) {
    // The class a card's activity once had, and focus-within on a card, which misses its popups.
    assert.doesNotMatch(
      connection,
      /\.input-focused\b|'input-focused'/,
      `${name}: use .card-active`,
    )
    assert.doesNotMatch(
      connection,
      /(terminal|note|file)-card[^{]*:focus-within/,
      `${name}: a card's focus is .card-active, which counts its popups`,
    )
  }
})
