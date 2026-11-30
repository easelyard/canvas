import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, nextTick, ref } from 'vue'
import { cardMenuOpen, holdsCardMenu, useCardMenu } from './card-menu.ts'

// A card whose menu is open stays active: focus is in the menu, outside the card, so the card is
// found from the menu's trigger. One menu is open at a time.
test('an open card menu belongs to the card of its trigger, one at a time', async () => {
  const card = (name: string) => {
    const root = {
      name,
      closest: (selector: string) => (selector === '[data-card-root]' ? root : null),
    }
    const trigger = { closest: root.closest } as unknown as HTMLElement
    return { root: root as unknown as Element, trigger }
  }
  const a = card('a'),
    b = card('b')
  const scope = effectScope()
  const [menuA, menuB, triggerA] = scope.run(() => {
    const triggerA = ref<HTMLElement | undefined>(a.trigger)
    return [useCardMenu(triggerA), useCardMenu(ref(b.trigger)), triggerA] as const
  })!
  assert.equal(cardMenuOpen.value, false)
  menuA.value = true
  assert(holdsCardMenu(a.root))
  assert(!holdsCardMenu(b.root))
  assert(!holdsCardMenu(undefined))
  menuB.value = true
  assert.equal(menuA.value, false, 'opening another card menu closes the first')
  assert(holdsCardMenu(b.root) && !holdsCardMenu(a.root))
  menuA.value = false
  assert(holdsCardMenu(b.root), 'closing a menu that is not open leaves the open one')
  menuA.value = true
  // The trigger moves to the maximized card: the open menu follows it there.
  const maximized = card('maximized')
  triggerA.value = maximized.trigger
  await nextTick()
  assert(holdsCardMenu(maximized.root) && !holdsCardMenu(a.root))
  scope.stop()
  assert.equal(cardMenuOpen.value, false, 'an unmounted menu is closed')
})
