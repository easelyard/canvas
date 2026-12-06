import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { menuHasCheckbox, menuUiFor } from '../../composables/canvas/card-surface'

// A menu or popover inside a card is opened through useCardSurface: a card stops a press where it
// starts, so only the surface's capture listener dismisses it, only one card surface is open at a
// time, and a checkbox item keeps the room its check needs. These tests keep the width rule honest,
// keep a card from growing a hand-wired menu again, and keep every trigger saying that it is open.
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
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter(
    (name) => name.endsWith('.vue') && cardDirectories.some((dir) => name.startsWith(dir + '/')),
  )
  .map((name) => ({ name, source: readFileSync(path.join(root, name), 'utf8') }))
const menus = sources.filter(
  ({ source }) => source.includes('<UDropdownMenu') || source.includes('<UPopover'),
)
// Every component's menus are checked for their open state; a surface rule is a card's alone.
const componentMenus = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.vue') && name.startsWith('components/'))
  .map((name) => ({ name, source: readFileSync(path.join(root, name), 'utf8') }))
  .filter(({ source }) => source.includes('<UDropdownMenu') || source.includes('<UPopover'))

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

test('every menu or popover in a card is opened through the card surface', () => {
  const handWired = menus
    .filter(({ name }) => !exempt[name])
    .filter(({ source }) => !source.includes('useCardSurface'))
    .map(({ name }) => name)
  assert.deepEqual(handWired, [], 'a card menu must use useCardSurface')
  for (const name of Object.keys(exempt))
    assert.ok(
      menus.some((menu) => menu.name === name),
      `${name} no longer renders a menu; drop its exemption`,
    )
})

/**
 * Every trigger in a component says that what it opens is open. A menu opens through
 * `v-model:open` (or `:open` where its state is driven), and the trigger it is attached to binds
 * `:active` to that state. A popover whose trigger is a sibling (`:reference`) is checked against
 * its whole file, since the button sits before it. Nuxt UI only shows `active` when a colour and
 * variant are set; the app sets them once in vite.config.ts, which the last test keeps.
 */
test('every menu and popover trigger shows its open state', () => {
  const failures: string[] = []
  const openPattern = /(?:v-model:open|:open)="([^"]+)"/u
  const activePattern = /:active="([^"]+)"/gu
  for (const { name, source } of componentMenus) {
    for (const match of source.matchAll(/<(UDropdownMenu|UPopover)\b([\s\S]*?)>/gu)) {
      const tag = match[1]!
      const line = source.slice(0, match.index).split('\n').length
      const open = openPattern.exec(match[2]!)?.[1]
      if (!open) {
        failures.push(`${name}:${line} ${tag} has no open binding`)
        continue
      }
      const base = open.match(/^[A-Za-z_$][\w$]*/u)?.[0] ?? open
      const own = /:reference="/u.test(match[2]!)
      const haystack = own
        ? source
        : source.slice(match.index! + match[0].length, match.index! + match[0].length + 3000)
      const refuses = new RegExp(`(^|[^\\w$])${base.replaceAll('$', '\\$')}($|[^\\w$])`, 'u')
      if (![...haystack.matchAll(activePattern)].some((active) => refuses.test(active[1]!)))
        failures.push(`${name}:${line} ${tag} does not bind :active to ${open}`)
    }
  }
  assert.deepEqual(failures, [], 'a trigger must show that its menu is open')
})

test('a button shows its active state wherever it is used', () => {
  const vite = readFileSync(
    fileURLToPath(new URL('../../../../vite.config.ts', import.meta.url)),
    'utf8',
  )
  assert.match(
    vite,
    /button:\s*\{\s*defaultVariants:\s*\{[^}]*activeColor:\s*'neutral'[^}]*activeVariant:\s*'soft'/u,
    'vite.config.ts gives every bare :active a visible colour and variant',
  )
})
