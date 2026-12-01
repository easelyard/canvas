import { computed } from 'vue'
import {
  createSharedComposable,
  useActiveElement,
  useEventListener,
  useWindowFocus,
} from '@vueuse/core'

/**
 * The control a popup (a menu, a popover) belongs to: the element whose `aria-controls` names the
 * popup or one of its ancestors, followed through nested popups. Popups are drawn above the page,
 * outside what opened them, so focus in one stands for focus at its control.
 */
export function popupOwner(element: Element | null | undefined): Element | undefined {
  let owner: Element | undefined
  for (let current = element ?? null; current;) {
    const popup = current.closest('[id]')
    if (!popup) break
    const control = document.querySelector(`[aria-controls~="${CSS.escape(popup.id)}"]`)
    if (control) current = owner = control
    else current = popup.parentElement
  }
  return owner
}

// Terminals update many DOM rows. Observe document focus/removal once for the app,
// rather than giving every terminal its own document-wide mutation observer.
export const useDocumentFocus = createSharedComposable(() => {
  const activeElement = useActiveElement({ triggerOnRemoval: true })
  // The parent gets a window blur, not a focus event on the iframe element.
  useEventListener(window, 'blur', () => {
    if (document.activeElement instanceof HTMLIFrameElement)
      activeElement.value = document.activeElement
  })
  /**
   * Where focus stands in the page: in a popup (a menu, a popover) it stands at the control that
   * opened it, so whatever holds that control still holds focus while its popup is open.
   */
  const focusedElement = computed(() => popupOwner(activeElement.value) ?? activeElement.value)
  return { activeElement, focusedElement, windowFocused: useWindowFocus() }
})
