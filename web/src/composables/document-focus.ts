import { computed, inject, provide, type InjectionKey } from 'vue'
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
    const control = (popup.ownerDocument ?? document).querySelector(
      `[aria-controls~="${CSS.escape(popup.id)}"]`,
    )
    if (control) current = owner = control
    else current = popup.parentElement
  }
  return owner
}

// Terminals update many DOM rows. Observe document focus/removal once for the app,
// rather than giving every terminal its own document-wide mutation observer.
function observeFocus(window: Window) {
  const document = window.document
  const activeElement = useActiveElement({ window, document, triggerOnRemoval: true })
  // The parent gets a window blur, not a focus event on the iframe element.
  useEventListener(window, 'blur', () => {
    const element = document.activeElement
    if (element?.localName === 'iframe') activeElement.value = element as HTMLIFrameElement
  })
  /**
   * Where focus stands in the page: in a popup (a menu, a popover) it stands at the control that
   * opened it, so whatever holds that control still holds focus while its popup is open.
   */
  const focusedElement = computed(() => popupOwner(activeElement.value) ?? activeElement.value)
  const windowFocused = useWindowFocus({ window })
  const contentFocused = computed(
    () => windowFocused.value || activeElement.value?.localName === 'iframe',
  )
  return { activeElement, focusedElement, windowFocused, contentFocused }
}
const pageFocus = createSharedComposable(() => observeFocus(window))
const cardWindow: InjectionKey<Window> = Symbol('card window')
const cardFocus: InjectionKey<ReturnType<typeof observeFocus>> = Symbol('card focus')
export function provideCardWindow(target: Window) {
  provide(cardWindow, target)
  provide(cardFocus, observeFocus(target))
}
export function useCardWindow() {
  return inject(cardWindow, window)
}
export function useDocumentFocus() {
  return inject(cardFocus) ?? pageFocus()
}
