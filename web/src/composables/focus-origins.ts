import { popupOwner } from './document-focus.ts'

// Where focus goes back to when a dialog closes. What had it is often gone by then: the item of a
// menu, or the button of a dialog that gave way to this one. Each layer therefore remembers every
// element that focus passed on its way there, and gives it back to the last that is still shown.

const layers = '[role="menu"], [role="dialog"], [role="alertdialog"]'
const origins = new WeakMap<Element, HTMLElement[]>()

/** Say where focus was when a layer opened, the last place first. */
export function rememberOrigins(opened: Element, elements: HTMLElement[]) {
  // A menu opens inside the element that places it.
  const layer = opened.matches(layers) ? opened : opened.querySelector(layers)
  if (layer) origins.set(layer, elements)
}

/** The element with focus, then where focus was before each layer it is in. */
export function focusOrigins(): HTMLElement[] {
  const focused = document.activeElement
  if (!(focused instanceof HTMLElement) || focused === document.body) return []
  const layer = focused.closest(layers)
  if (!layer) return [focused]
  const owner = popupOwner(layer)
  return [focused, ...(origins.get(layer) ?? []), ...(owner instanceof HTMLElement ? [owner] : [])]
}

/** The first of them that is still in the page, and not in a layer on its way out. */
export const standingOrigin = (elements: HTMLElement[]) =>
  elements.find(
    (element) =>
      element.isConnected && element.closest<HTMLElement>(layers)?.dataset.state !== 'closed',
  )
