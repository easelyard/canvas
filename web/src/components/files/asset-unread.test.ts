import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// An Asset that came or changed since it was last opened wears one mark, wherever a list shows it:
// the Assets page and a terminal's own list are the same AssetTimeline, so its scoped style owns
// the mark. A page-level rule once left a terminal's list without one.
const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (name: string) => readFileSync(path.join(root, name), 'utf8')
const styles = (name: string) =>
  [...read(name).matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]!).join('\n')

test('an unread Asset wears the same mark in every list, decided in one place', () => {
  assert.match(
    styles('components/files/AssetTimeline.vue'),
    /\.feature-row\.unread[^{]*\{[^}]*box-shadow/,
  )
  for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.vue') || name.endsWith('AssetTimeline.vue')) continue
    assert.doesNotMatch(
      styles(name),
      /\.feature-row\.unread/,
      `${name}: the mark belongs to AssetTimeline`,
    )
  }
})
