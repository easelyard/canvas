import { onBeforeUnmount, watch, type Ref } from 'vue'

// A card is active or not, nothing in between: active while its content holds focus, as a window
// is while its contents do. Any press on a card makes it active, wherever it lands: on the content
// (CardContent picks it), on the header, a header button or the card's edge (here), and Enter or
// Space on a card's frame does the same. A press that opens a menu, a popover or a dialog leaves
// focus to it; whatever a button does runs first, and the card is made active only after.
//
// Each card says how its content takes focus, since that differs: a terminal focuses its input,
// a note its editor, an Asset list its body.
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

// Pressing these leaves focus where they put it: fields and editors, controls that open something,
// the content itself (CardContent picks it), and the layout editor's own handles.
const keepsFocus = [
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '[aria-haspopup]',
  '[data-preserve-content-focus]',
  '.card-content',
  '.card-layout-mask',
].join(',')

/** A press anywhere on the page: on a card, the card becomes active once the press is done. */
export function cardPressed(event: PointerEvent) {
  if (event.button !== 0 || !(event.target instanceof Element)) return
  const card = event.target.closest<HTMLElement>('[data-card-root]')
  const activate = card && activators.get(card)
  if (!activate || event.target.closest(keepsFocus)) return
  const done = (end: Event) => {
    window.removeEventListener('pointerup', done, true)
    window.removeEventListener('pointercancel', done, true)
    if (end.type === 'pointercancel') return
    // After the click this press makes: a button acts first, then the card takes focus unless
    // that act put it somewhere else (a dialog, a menu, the composer).
    setTimeout(() => {
      const focus = document.activeElement
      // The card's own canvas node (focused by the canvas on a press) is part of the card.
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

/** Enter or Space on a card's own frame (its focusable canvas node) makes it active. */
export function cardKey(event: KeyboardEvent) {
  if (!['Enter', ' '].includes(event.key) || !(event.target instanceof Element)) return
  if (!event.target.matches('.vue-flow__node')) return
  const card = event.target.querySelector('[data-card-root]')
  const activate = card && activators.get(card)
  if (!activate) return
  event.preventDefault()
  activate()
}
