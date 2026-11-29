import type { Directive } from 'vue'

// One rule for everything on a card that is not the card itself: a press, a drag or a double-click
// acts there alone. vue-flow and d3 start a card drag or a canvas pan from a press that reaches the
// card (mousedown, touchstart) and react to a double-click on it, so those stop where they start,
// and pointerdown with them, so no handler above takes the press for one on the card. A click still
// reaches the card and selects it, as any click on a card does. The rule is in the listeners alone:
// a mark in `class` would be lost whenever a component rewrites its own classes.
const stop = (event: Event) => event.stopPropagation()
const presses = ['pointerdown', 'mousedown', 'touchstart', 'dblclick'] as const
const listening = { passive: true }

export const vCardControl: Directive<HTMLElement> = {
  mounted(element) {
    for (const type of presses) element.addEventListener(type, stop, listening)
  },
  beforeUnmount(element) {
    for (const type of presses) element.removeEventListener(type, stop)
  },
}
