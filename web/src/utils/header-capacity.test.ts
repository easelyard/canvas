import test from 'node:test'
import assert from 'node:assert/strict'
import { headerShortcuts } from './header-capacity.ts'

const shown = (...args: Parameters<typeof headerShortcuts>) => [...headerShortcuts(...args)]
const terminal = [['previous', 'next'], 'keyboard', ['composer', 'assets'], 'zoom', 'add']
const keys = ['keyboard', 'zoom', 'composer', 'assets', 'add']

test('the menu and the way out keep two places; shortcuts take the rest in order', () => {
  assert.deepEqual(shown(88, keys, terminal), [])
  // Two free places: the keyboard takes one; Compose and Assets would need two.
  assert.deepEqual(shown(176, keys, terminal), ['keyboard'])
  // Three: the group fits after the keyboard; zoom would need a fourth.
  assert.deepEqual(shown(220, keys, terminal), ['keyboard', 'composer', 'assets'])
  assert.deepEqual(shown(264, keys, terminal), ['keyboard', 'composer', 'assets', 'zoom'])
})

test('a group shows together or not at all, and ends the row when it does not fit', () => {
  // The group does not split, and zoom, after it, does not take the place it leaves.
  assert.deepEqual(shown(176, ['keyboard', 'composer', 'assets', 'zoom'], terminal), ['keyboard'])
  // Without the keyboard (a shown capture app) the group comes first.
  assert.deepEqual(shown(176, ['composer', 'assets', 'zoom'], terminal), ['composer', 'assets'])
})

test('only shortcuts the header has take places, those it does not name last', () => {
  assert.deepEqual(shown(264, ['copy', 'rendered', 'zoom'], ['copy', 'zoom']), [
    'copy',
    'zoom',
    'rendered',
  ])
  assert.deepEqual(shown(Number.NaN, ['copy'], ['copy']), [])
})
