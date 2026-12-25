// Dismiss a surface on a press outside it, before any canvas or terminal gesture stops that press.
// The press that dismissed it also chose where focus goes: the surface never takes focus back to
// its trigger afterwards, so a press on a terminal leaves the terminal focused.
import { computed, type Ref } from 'vue'
import { unrefElement, useEventListener, type MaybeComputedElementRef } from '@vueuse/core'
import { useCardWindow } from './document-focus.ts'

/** Reka closes a header menu for any press but the canvas's own, which never reach it. */
export const onlyOnCanvas = {
  outside: (event: Event) =>
    event.target instanceof Element && !!event.target.closest('.graph-wrap, .focus-overlay'),
}

export function usePointerDismiss(
  open: Ref<boolean>,
  trigger: MaybeComputedElementRef,
  options: { outside?: (event: Event) => boolean } = {},
) {
  const { document } = useCardWindow()
  let dismissed = false
  useEventListener(
    computed(() => (open.value ? document : undefined)),
    'pointerdown',
    (event: Event) => {
      const anchor = unrefElement(trigger)
      const contentId = anchor?.getAttribute('aria-controls')
      const content = contentId ? anchor?.ownerDocument.getElementById(contentId) : undefined
      const path = event.composedPath()
      if ([anchor, content].some((element) => element && path.includes(element))) return
      if (options.outside && !options.outside(event)) return
      dismissed = true
      open.value = false
    },
    { capture: true, passive: true },
  )

  return {
    // The press is this surface's dismissal: the runtime's own outside handling would otherwise
    // keep its modal policy, which returns focus to the trigger (and on a modal menu, after its
    // exit animation, steals focus from whatever the press focused).
    onInteractOutside(event: Event) {
      if (dismissed) event.preventDefault()
    },
    onCloseAutoFocus(event: Event) {
      // The press already decided where focus is; keep it there.
      if (dismissed) event.preventDefault()
      dismissed = false
    },
  }
}
