import { onBeforeUnmount, watch, type Ref } from 'vue'

// A card is active or not, nothing in between: active while its content holds focus, as a window
// is while its contents do. On a desktop layout a press on a card's header (its title, its empty
// part, its icon) makes the card active, as a click inside its content already does (CardContent).
// The header's buttons act and keep their own focus rules; a press on the canvas, or Escape, makes
// the card inactive. Touch layouts open a card by a tap and keep their own rule.
//
// Each card says how its content takes focus, since that differs: a terminal focuses its input,
// a note its editor at the caret, an Asset its file or its list.
const activators = new WeakMap<Element, () => void>()

/** Makes `root` a card whose content `activate` focuses. */
export function useCardActivation(root: Ref<HTMLElement | undefined>, activate: () => void) {
  watch(
    root,
    (element, previous) => {
      if (previous) {
        activators.delete(previous)
        delete previous.dataset.cardRoot
      }
      if (!element) return
      activators.set(element, activate)
      element.dataset.cardRoot = ''
    },
    { immediate: true, flush: 'post' },
  )
  onBeforeUnmount(() => {
    if (root.value) activators.delete(root.value)
  })
}

// Inside a header, these act on their own: buttons, fields and anything that opens something.
const control = 'button,a[href],input,textarea,select,[contenteditable="true"],[role="button"]'

/**
 * A press on a card's header makes the card active once the press is done, when nothing else took
 * focus by then (a menu, a dialog) and the press did not drag the card.
 */
export function cardPressed(event: PointerEvent, mobile: boolean) {
  if (mobile || event.button !== 0 || !(event.target instanceof Element)) return
  const header = event.target.closest('.drag-handle')
  const card = header?.closest<HTMLElement>('[data-card-root]')
  const activate = card && activators.get(card)
  if (!activate || event.target.closest(control)) return
  const start = { x: event.clientX, y: event.clientY }
  const done = (end: PointerEvent) => {
    window.removeEventListener('pointerup', done, true)
    window.removeEventListener('pointercancel', done, true)
    if (
      end.type === 'pointercancel' ||
      Math.hypot(end.clientX - start.x, end.clientY - start.y) > 4
    )
      return
    setTimeout(() => {
      const focus = document.activeElement
      const frame = card.closest('.vue-flow__node') ?? card
      if (!card.isConnected) return
      if (focus && focus !== document.body && !frame.contains(focus)) return
      if (focus?.closest('.card-content')) return
      activate()
    })
  }
  window.addEventListener('pointerup', done, true)
  window.addEventListener('pointercancel', done, true)
}

/** Enter on a card's own frame (its focusable canvas node) makes it active, as a press does. */
export function cardKey(event: KeyboardEvent) {
  if (event.key !== 'Enter' || !(event.target instanceof Element)) return
  if (!event.target.matches('.vue-flow__node')) return
  const card = event.target.querySelector('[data-card-root]')
  const activate = card && activators.get(card)
  if (!activate) return
  event.preventDefault()
  activate()
}
