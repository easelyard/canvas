import { computed, ref, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue'
import { useEventListener, useTimeoutFn } from '@vueuse/core'

export interface PreviewControlsOptions {
  /** Keep controls shown at all times (e.g. touch layout). */
  alwaysShown?: MaybeRefOrGetter<boolean>
  /** Keep controls shown while a portaled surface (e.g. a dropdown menu) is open. */
  pinned?: MaybeRefOrGetter<boolean>
  /** Sync initial hover when interactive controls become ready (e.g. dialog opened under cursor). */
  ready?: MaybeRefOrGetter<boolean>
  /** Grace delay before hiding controls after pointer leaves or focus exits. */
  delayMs?: number
}

const DEFAULT_HIDE_DELAY_MS = 1500

const isHovered = (element: HTMLElement | null | undefined) => Boolean(element?.matches?.(':hover'))

const hasFocus = (element: HTMLElement | null | undefined) => {
  const active = element?.ownerDocument?.activeElement
  return Boolean(active && element?.contains(active))
}

/**
 * Show floating preview controls while hovered, keyboard-focused, or pinned (e.g. an open menu),
 * and fade them out after a short grace period once pointer and focus leave. Listeners bind to
 * `root` alone so detached Document Picture-in-Picture windows work identically.
 */
export function usePreviewControls(
  root: Readonly<Ref<HTMLElement | null | undefined>>,
  options: PreviewControlsOptions = {},
) {
  const {
    alwaysShown = false,
    pinned = false,
    ready = true,
    delayMs = DEFAULT_HIDE_DELAY_MS,
  } = options
  const shown = ref(false)
  let hovered = false
  let focused = false

  const hide = useTimeoutFn(() => (shown.value = false), delayMs, { immediate: false })

  function show() {
    hide.stop()
    shown.value = true
  }

  function scheduleHide() {
    if (!toValue(pinned)) hide.start()
  }

  useEventListener(root, 'pointerenter', () => {
    hovered = true
    show()
  })
  useEventListener(root, 'pointerleave', () => {
    hovered = false
    if (!focused && !hasFocus(root.value)) scheduleHide()
  })
  useEventListener(root, 'focusin', () => {
    focused = true
    show()
  })
  useEventListener(root, 'focusout', (event: FocusEvent) => {
    const next = event.relatedTarget as Node | null
    if (next && root.value?.contains(next)) return
    focused = false
    if (!hovered && !isHovered(root.value)) scheduleHide()
  })

  watch(
    [root, () => Boolean(toValue(ready))],
    ([element, isReady]) => {
      if (element && isReady && isHovered(element)) {
        hovered = true
        show()
      }
    },
    { immediate: true, flush: 'post' },
  )

  watch(
    () => Boolean(toValue(pinned)),
    (isPinned, wasPinned) => {
      if (isPinned) {
        show()
      } else if (wasPinned) {
        const element = root.value
        hovered = isHovered(element)
        focused = hasFocus(element)
        if (hovered || focused) show()
        else scheduleHide()
      }
    },
    { immediate: true },
  )

  const visible = computed(() => Boolean(toValue(alwaysShown) || toValue(pinned) || shown.value))

  return { visible }
}
