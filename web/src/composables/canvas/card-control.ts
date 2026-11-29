import type { Directive, DirectiveBinding } from 'vue'

// One rule for every control placed on a card: pressing, dragging or double-clicking it acts on the
// control alone. vue-flow reads `nodrag` (the card does not move) and `nopan` (the canvas does not
// pan); the press stops at the control, so the card is not selected and the gesture does not reach
// the card. A control that scrolls inside itself (`v-card-control:scroll`) also keeps the wheel
// (`nowheel`). Card content follows its own rule in CardContent.
//
// Vue rewrites `class` when a binding changes, so the marks are put back after every update.
const stop = (event: Event) => event.stopPropagation()
const scrolls = (binding: DirectiveBinding) => binding.arg === 'scroll'
const stopped = (binding: DirectiveBinding) => [
  'pointerdown',
  'mousedown',
  'dblclick',
  ...(scrolls(binding) ? ['wheel'] : []),
]
function mark(element: HTMLElement, binding: DirectiveBinding) {
  element.classList.add('nodrag', 'nopan')
  if (scrolls(binding)) element.classList.add('nowheel')
}

export const vCardControl: Directive<HTMLElement> = {
  mounted(element, binding) {
    mark(element, binding)
    for (const type of stopped(binding)) element.addEventListener(type, stop)
  },
  updated: mark,
  beforeUnmount(element, binding) {
    for (const type of stopped(binding)) element.removeEventListener(type, stop)
  },
}
