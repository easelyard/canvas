import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { menuHasCheckbox, menuUiFor } from '../../composables/canvas/card-surface'

// A menu or popover inside a card is opened through useCardSurface: a card stops a press where it
// starts, so only the surface's capture listener dismisses it, only one card surface is open at a
// time, and a checkbox item keeps the room its check needs. These tests keep the width rule honest
// and keep a card from growing a hand-wired menu again.
test('a menu keeps room for a check when it has a checkbox item, at any depth', () => {
  const link = { label: 'Rename', icon: 'i-lucide-pencil' }
  const check = { label: 'Record input', type: 'checkbox' as const, checked: true }
  assert.equal(menuHasCheckbox([link]), false)
  assert.equal(menuHasCheckbox([[link]]), false)
  assert.equal(menuHasCheckbox(undefined), false)
  assert.equal(menuHasCheckbox([link, check]), true)
  assert.equal(menuHasCheckbox([[link], [check]]), true, 'a group of its own')
  assert.equal(menuHasCheckbox([{ label: 'Record', children: [check] }]), true, 'a submenu')
})

test('a menu with a checkbox reserves its check width, one without keeps its theme', () => {
  const check = { label: 'Record input', type: 'checkbox' as const, checked: false }
  const base = { content: 'w-52', itemTrailing: 'gap-2' }
  assert.equal(menuUiFor(undefined, [{ label: 'Rename' }]), undefined)
  assert.deepEqual(menuUiFor(base, [{ label: 'Rename' }]), base)
  const ui = menuUiFor(base, [check])
  assert.equal(ui?.content, 'w-52', 'other slots keep their classes')
  assert.match(String(ui?.itemTrailing), /min-w-4/u)
  assert.match(String(ui?.itemTrailing), /gap-2/u, 'the menu’s own classes stay')
})

const root = fileURLToPath(new URL('../..', import.meta.url))
const cardDirectories = [
  'components/canvas',
  'components/terminal',
  'components/notes',
  'components/files',
]
/** Menus and popovers that are not card surfaces, and why. */
const exempt: Record<string, string> = {
  // A dialog or a page's header, not inside a card: its own dismissal already runs.
  'components/canvas/CanvasHeader.vue': 'workspace header, not a card',
  'components/canvas/OverviewDisplayMenu.vue': 'overview header, not a card',
  'components/files/DownloadPreviewDialog.vue': 'dialog, not a card',
  'components/terminal/WindowContentDialog.vue': 'window dialog, not a card',
  // A hover panel with its own capture dismissal (pointerdown and wheel) and the shared owner.
  'components/terminal/PaneIndicators.vue': 'hover panel with its own capture dismissal',
}
const menus = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter(
    (name) => name.endsWith('.vue') && cardDirectories.some((dir) => name.startsWith(dir + '/')),
  )
  .filter((name) => {
    const source = readFileSync(path.join(root, name), 'utf8')
    return source.includes('<UDropdownMenu') || source.includes('<UPopover')
  })

test('every menu or popover in a card is opened through the card surface', () => {
  const handWired = menus.filter((name) => {
    if (exempt[name]) return false
    return !readFileSync(path.join(root, name), 'utf8').includes('useCardSurface')
  })
  assert.deepEqual(handWired, [], 'a card menu must use useCardSurface')
  for (const name of Object.keys(exempt))
    assert.ok(menus.includes(name), `${name} no longer renders a menu; drop its exemption`)
})
