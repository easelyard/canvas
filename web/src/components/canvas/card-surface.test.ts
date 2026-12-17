import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import {
  cardSurfaceProps,
  menuHasCheckbox,
  menuUiFor,
} from '../../composables/canvas/card-surface.ts'

// A menu or popover inside a card is opened through useCardSurface: a card stops a press where it
// starts, so only the surface's capture listener dismisses it, only one card surface is open at a
// time, and a checkbox item keeps the room its check needs. These tests check those bindings
// and the width reserved for checkmarks.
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

test('a card menu is never modal and follows its trigger every frame', () => {
  const updates: boolean[] = []
  const props = cardSurfaceProps(
    true,
    (open) => updates.push(open),
    // A call site says where the menu sits, never how it follows.
    { side: 'bottom', align: 'end', sideOffset: 6, updatePositionStrategy: 'optimized' },
    { content: 'w-52' },
  )
  assert.equal(props.open, true)
  assert.equal(props.modal, false, 'a press outside reaches the page behind the menu')
  assert.equal(props.content.side, 'bottom', 'a menu keeps the side it asked for')
  assert.equal(props.content.align, 'end')
  assert.equal(props.content.sideOffset, 6)
  assert.equal(props.content.updatePositionStrategy, 'always', 'the surface decides how it follows')
  assert.deepEqual(props.ui, { content: 'w-52' })
  props['onUpdate:open'](false)
  assert.deepEqual(updates, [false], 'the menu reports its own opening and closing')
})

const root = path.resolve(import.meta.dirname, '../..')
const cardDirectories = [
  'components/canvas',
  'components/terminal',
  'components/notes',
  'components/files',
]
const componentMenus = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.vue') && name.startsWith('components/'))
  .map((name) => ({ name, connection: readFileSync(path.join(root, name), 'utf8') }))
  .filter(
    ({ connection }) => connection.includes('<UDropdownMenu') || connection.includes('<UPopover'),
  )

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

test('a card surface binds the surface itself, so no call site decides modal or tracking', () => {
  const users = componentMenus.filter(({ connection }) => connection.includes('useCardSurface('))
  assert(users.length > 0, 'the components using the surface are found')
  for (const { name, connection } of users) {
    const declarations = [...connection.matchAll(/const \{([^}]*)\} = useCardSurface\(/gu)]
    assert(declarations.length > 0, `${name}: destructured useCardSurface`)
    for (const [, fields] of declarations) {
      const names = fields.split(',').map((field) => field.split(':').at(-1)!.trim())
      const surface = names.find((field) => /surface$/iu.test(field))
      assert(surface, `${name}: a surface menu takes the surface bindings`)
      assert(
        connection.includes(`v-bind="${surface}"`),
        `${name}: the menu binds v-bind="${surface}"`,
      )
    }
    assert(!/:modal=/u.test(connection), `${name}: the surface decides whether it is modal`)
  }
})

test('every menu or popover in a card is opened through the card surface', () => {
  const menus = componentMenus.filter(({ name }) =>
    cardDirectories.some((dir) => name.startsWith(dir + '/')),
  )
  const handWired = menus
    .filter(({ name }) => !exempt[name])
    .filter(({ connection }) => !connection.includes('useCardSurface'))
    .map(({ name }) => name)
  assert.deepEqual(handWired, [], 'a card menu must use useCardSurface')
  for (const name of Object.keys(exempt))
    assert.ok(
      menus.some((menu) => menu.name === name),
      `${name} no longer renders a menu; drop its exemption`,
    )
})
