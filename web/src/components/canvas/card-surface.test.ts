import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cardSurfaceProps, menuHasCheckbox, menuUiFor } from '../../composables/canvas/card-surface'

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

const root = fileURLToPath(new URL('../..', import.meta.url))
const cardDirectories = [
  'components/canvas',
  'components/terminal',
  'components/notes',
  'components/files',
]
const connections = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter(
    (name) => name.endsWith('.vue') && cardDirectories.some((dir) => name.startsWith(dir + '/')),
  )
  .map((name) => ({ name, connection: readFileSync(path.join(root, name), 'utf8') }))
const menus = connections.filter(
  ({ connection }) => connection.includes('<UDropdownMenu') || connection.includes('<UPopover'),
)
// Every component's menus are checked for their open state; a surface rule is a card's alone.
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

/**
 * Every trigger in a component says that what it opens is open. A menu opens through
 * `v-model:open` (or `:open` where its state is driven), and each button in its default slot —
 * its trigger — binds `:active` to that state. Only that menu's own default slot is read, so a
 * second menu, or any later button, cannot satisfy the check. A popover whose trigger is a
 * sibling (`:reference`) is checked against its whole file, since the button sits before it.
 * Nuxt UI only shows `active` when a colour and variant are set; the app sets them once in
 * vite.config.ts, which the last test keeps.
 */
/**
 * The open state a surface binding carries: `useCardSurface` hands back the `open` it was
 * destructured into, and the surface whose name a menu binds (`v-bind="surface"`).
 */
function surfaceOpen(connection: string, surface: string): string | undefined {
  for (const [, fields] of connection.matchAll(/const \{([^}]*)\} = useCardSurface\(/gu)) {
    const pairs = fields
      .split(',')
      .map((field) => field.trim())
      .filter(Boolean)
      .map((field) => {
        const [key, value] = field.split(':').map((part) => part.trim())
        return { key: key!, value: value ?? key! }
      })
    if (pairs.find((pair) => pair.key === 'surface')?.value !== surface) continue
    return pairs.find((pair) => pair.key === 'open')?.value
  }
  return undefined
}

test('every menu and popover trigger shows its open state', () => {
  const failures: string[] = []
  const openPattern = /(?:v-model:open|:open|v-bind)="([^"]+)"/u
  const binds = (active: string, base: string) =>
    new RegExp(`(^|[^\\w$])${base.replaceAll('$', '\\$')}($|[^\\w$])`, 'u').test(active)
  for (const { name, connection } of componentMenus) {
    for (const match of connection.matchAll(/<(UDropdownMenu|UPopover)\b([\s\S]*?)>/gu)) {
      const tag = match[1]!
      const line = connection.slice(0, match.index).split('\n').length
      const tagOpen = openPattern.exec(match[2]!)
      const bound = match[2]!.includes('v-bind="') ? tagOpen?.[1] : undefined
      const open = bound ? surfaceOpen(connection, bound) : tagOpen?.[1]
      if (!open) {
        failures.push(`${name}:${line} ${tag} has no open binding`)
        continue
      }
      const base = open.match(/^[A-Za-z_$][\w$]*/u)?.[0] ?? open
      if (/:reference="/u.test(match[2]!)) {
        // Its trigger is a sibling, often far above: the whole file is the only scope left.
        const anywhere = [...connection.matchAll(/:active="([^"]+)"/gu)].some((active) =>
          binds(active[1]!, base),
        )
        if (!anywhere) failures.push(`${name}:${line} ${tag} does not bind :active to ${open}`)
        continue
      }
      // The trigger is the default slot's button: read that slot alone, never a later menu's.
      const start = match.index! + match[0].length
      const end = connection.slice(start).search(new RegExp(`</${tag}`, 'u'))
      if (end === -1) {
        failures.push(`${name}:${line} ${tag} is not closed`)
        continue
      }
      const block = connection.slice(start, start + end)
      // Any `<template #…>…</template>` is content, not trigger; nesting is counted.
      const slots: Array<[number, number]> = []
      const stack: Array<{ at: number; slot: boolean }> = []
      for (const template of block.matchAll(/<\/?template\b[^>]*>/gu)) {
        if (template[0].startsWith('</')) {
          const opened = stack.pop()
          if (opened?.slot) slots.push([opened.at, template.index!])
        } else stack.push({ at: template.index!, slot: template[0].includes('#') })
      }
      const inSlot = (index: number) => slots.some(([from, to]) => index > from && index < to)
      const triggers = [...block.matchAll(/<UButton\b([\s\S]*?)>/gu)].filter(
        (button) => !inSlot(button.index!),
      )
      if (!triggers.length) {
        failures.push(`${name}:${line} ${tag} has no default-slot button`)
        continue
      }
      for (const trigger of triggers) {
        const at = connection.slice(0, start + trigger.index!).split('\n').length
        const active = /:active="([^"]+)"/u.exec(trigger[1]!)?.[1]
        if (!active || !binds(active, base))
          failures.push(`${name}:${at} ${tag} trigger does not bind :active to ${open}`)
      }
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
