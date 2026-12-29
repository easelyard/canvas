import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { effectScope, nextTick, ref, type Ref } from 'vue'
import { usePreviewControls } from './preview-controls.ts'

class FakeElement extends EventTarget {
  hovered = false
  readonly children = new Set<Node>()
  readonly ownerDocument: { activeElement: Node | null } = { activeElement: null }

  matches(selector: string) {
    return selector === ':hover' && this.hovered
  }

  contains(node: Node | null) {
    return node === (this as unknown as Node) || (node !== null && this.children.has(node))
  }
}

function dispatchFocus(
  target: EventTarget,
  type: 'focusin' | 'focusout',
  relatedTarget: Node | null,
) {
  const event = new Event(type) as FocusEvent
  Object.defineProperty(event, 'relatedTarget', { value: relatedTarget })
  target.dispatchEvent(event)
}

function setup(
  t: TestContext,
  options?: {
    alwaysShown?: Ref<boolean>
    pinned?: Ref<boolean>
    ready?: Ref<boolean>
    delayMs?: number
    hovered?: boolean
  },
) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const element = new FakeElement()
  element.hovered = options?.hovered ?? false
  const root = ref<HTMLElement | null>(null)
  const scope = effectScope()
  t.after(() => scope.stop())
  let visible!: ReturnType<typeof usePreviewControls>['visible']
  scope.run(() => {
    ;({ visible } = usePreviewControls(root, {
      alwaysShown: options?.alwaysShown,
      pinned: options?.pinned,
      ready: options?.ready,
      delayMs: options?.delayMs,
    }))
  })
  return {
    element,
    root,
    visible,
    mount: async () => {
      root.value = element as unknown as HTMLElement
      await nextTick()
    },
    tick: (ms: number) => t.mock.timers.tick(ms),
  }
}

test('starts hidden on desktop, shows on hover, and fades after grace delay on leave', async (t) => {
  const h = setup(t)
  await h.mount()
  assert.equal(h.visible.value, false)

  h.element.hovered = true
  h.element.dispatchEvent(new Event('pointerenter'))
  assert.equal(h.visible.value, true)

  h.element.hovered = false
  h.element.dispatchEvent(new Event('pointerleave'))
  h.tick(1499)
  assert.equal(h.visible.value, true)
  h.tick(1)
  assert.equal(h.visible.value, false)

  // Re-entering before the grace timer fires cancels the pending hide.
  h.element.hovered = true
  h.element.dispatchEvent(new Event('pointerenter'))
  h.element.hovered = false
  h.element.dispatchEvent(new Event('pointerleave'))
  h.tick(1000)
  h.element.hovered = true
  h.element.dispatchEvent(new Event('pointerenter'))
  h.tick(2000)
  assert.equal(h.visible.value, true)
})

test('syncs initial hover when ready flips true under a stationary cursor', async (t) => {
  const ready = ref(false)
  const h = setup(t, { ready, hovered: true })
  await h.mount()
  assert.equal(h.visible.value, false)

  ready.value = true
  await nextTick()
  assert.equal(h.visible.value, true)

  // Leaving afterward still starts the grace timer cleanly.
  h.element.hovered = false
  h.element.dispatchEvent(new Event('pointerleave'))
  h.tick(1500)
  assert.equal(h.visible.value, false)
})

test('keeps controls visible during internal focus moves and hides after focus leaves', async (t) => {
  const h = setup(t)
  await h.mount()
  const buttonA = {} as Node
  const buttonB = {} as Node
  const outside = {} as Node
  h.element.children.add(buttonA)
  h.element.children.add(buttonB)

  h.element.ownerDocument.activeElement = buttonA
  dispatchFocus(h.element, 'focusin', null)
  assert.equal(h.visible.value, true)

  // Moving focus between sibling controls inside root never starts hide.
  h.element.ownerDocument.activeElement = buttonB
  dispatchFocus(h.element, 'focusout', buttonB)
  h.tick(2000)
  assert.equal(h.visible.value, true)

  // Pointer leave while focused keeps controls visible.
  h.element.dispatchEvent(new Event('pointerleave'))
  h.tick(2000)
  assert.equal(h.visible.value, true)

  // Focus leaving root while not hovered hides after the grace delay.
  h.element.ownerDocument.activeElement = outside
  dispatchFocus(h.element, 'focusout', outside)
  h.tick(1499)
  assert.equal(h.visible.value, true)
  h.tick(1)
  assert.equal(h.visible.value, false)
})

test('pinned keeps controls open across portal pointerleave and re-arms hide on close', async (t) => {
  const pinned = ref(false)
  const h = setup(t, { pinned })
  await h.mount()

  h.element.hovered = true
  h.element.dispatchEvent(new Event('pointerenter'))
  pinned.value = true
  await nextTick()

  // Moving pointer into a portaled dropdown fires pointerleave on root without hiding.
  h.element.hovered = false
  h.element.dispatchEvent(new Event('pointerleave'))
  h.tick(5000)
  assert.equal(h.visible.value, true)

  // Closing the dropdown while pointer is outside re-arms the grace timer.
  pinned.value = false
  await nextTick()
  assert.equal(h.visible.value, true)
  h.tick(1499)
  assert.equal(h.visible.value, true)
  h.tick(1)
  assert.equal(h.visible.value, false)

  // Closing the dropdown while pointer is back inside root keeps controls visible.
  pinned.value = true
  await nextTick()
  h.element.hovered = true
  pinned.value = false
  await nextTick()
  h.tick(5000)
  assert.equal(h.visible.value, true)
})

test('alwaysShown tracks runtime touch/inputMode switches immediately', async (t) => {
  const alwaysShown = ref(true)
  const h = setup(t, { alwaysShown })
  await h.mount()
  assert.equal(h.visible.value, true)

  alwaysShown.value = false
  await nextTick()
  assert.equal(h.visible.value, false)

  alwaysShown.value = true
  await nextTick()
  assert.equal(h.visible.value, true)
})
