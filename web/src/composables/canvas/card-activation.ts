import { computed, onBeforeUnmount, watch, type Ref } from 'vue'
import { useDocumentFocus } from '../document-focus.ts'

// A card is active or not, nothing in between: active while focus is anywhere in it, as a window
// is while anything in it holds focus: its content, its header and its buttons, a panel it opened
// (a composer, its Assets) or a popup it opened (its menu, a popover), which is drawn outside the
// card but holds focus for it (useCardActive). That is the one rule; no card lists the parts that
// count, since every part added later would be one that does not. On a desktop layout any press
// on a card makes it active: on its content (CardContent picks it), its header, a header button,
// its edge; dragging or resizing the card does too. Controls that open something (a menu, a
// popover) or keep focus where it is on purpose leave focus to what they do, and a press that
// pans the canvas is not a press on a card. A press elsewhere makes the card inactive (Escape
// belongs to the content: a terminal's program gets it). Touch layouts open a card by a tap.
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

/**
 * Whether the card at `root` is active: focus stands in it, where a popup's focus stands at the
 * control that opened it (useDocumentFocus), while this page has focus. A frame in the card (a
 * captured app, a site) holds focus for this page: the page's window is blurred meanwhile.
 */
export function useCardActive(root: Ref<HTMLElement | undefined>) {
  const { activeElement, focusedElement, windowFocused } = useDocumentFocus()
  return computed(
    () =>
      (windowFocused.value || activeElement.value instanceof HTMLIFrameElement) &&
      !!focusedElement.value &&
      !!root.value?.contains(focusedElement.value),
  )
}

// Pressing these leaves focus to them: fields, the content (it picks itself), controls that open
// something, controls that keep focus where it is, and the layout editor's handles.
const ownFocus = [
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '.card-content',
  '[aria-haspopup]',
  '[aria-expanded]',
  '[data-preserve-content-focus]',
  '.card-layout-mask',
].join(',')

const cardOf = (target: Element) =>
  target.closest<HTMLElement>('[data-card-root]') ??
  target.closest('.vue-flow__node')?.querySelector<HTMLElement>('[data-card-root]')

/**
 * A press on a card makes it active once the press is done: after a button's click has acted,
 * when nothing else took focus by then (a dialog, the composer), and when the press did not pan
 * the canvas (the pointer moved while the card stayed where it was, at the size it was).
 */
export function cardPressed(event: PointerEvent, mobile: boolean) {
  if (mobile || event.button !== 0 || !(event.target instanceof Element)) return
  const card = cardOf(event.target)
  const activate = card && activators.get(card)
  if (!activate || event.target.closest(ownFocus)) return
  const node = card.closest<HTMLElement>('.vue-flow__node')
  const place = () =>
    node ? `${node.style.transform} ${node.offsetWidth}x${node.offsetHeight}` : ''
  const start = { x: event.clientX, y: event.clientY, place: place() }
  const done = (end: PointerEvent) => {
    window.removeEventListener('pointerup', done, true)
    window.removeEventListener('pointercancel', done, true)
    if (end.type === 'pointercancel') return
    const moved = Math.hypot(end.clientX - start.x, end.clientY - start.y) > 4
    if (moved && place() === start.place) return
    setTimeout(() => {
      const focus = document.activeElement
      const frame = node ?? card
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
