<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import { useEventListener, useMutationObserver, useResizeObserver } from '@vueuse/core'
import { useToast } from '@nuxt/ui/composables/useToast'
import type { TiptapEditorHTMLElement } from '@tiptap/core'
import { uiZoom } from '../../composables/ui-scale'
import { useDocumentFocus } from '../../composables/document-focus'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import {
  notificationAtTop,
  notificationPortal,
  notificationSurface,
} from '../../composables/notifications/notification-surface'

const { portal } = defineProps<{ portal?: HTMLElement }>()
const target = computed(() => notificationSurface.value || portal || document.body)
let host: HTMLElement | undefined
let placed = false
let movement: Animation | undefined
const { toasts } = useToast()
const { activeElement } = useDocumentFocus()
const { flow, reducedMotion } = useCanvasScene()
const editing = computed(() => (toasts.value.length ? activeElement.value : null))
const cursor = computed(() =>
  editing.value?.closest('.terminal-surface')?.querySelector<HTMLElement>('.tg-cursor'),
)

function caretRect(element: Element) {
  if (cursor.value) return cursor.value.getBoundingClientRect()
  const editor = (element as TiptapEditorHTMLElement).editor
  if (editor?.isEditable) return editor.view.coordsAtPos(editor.state.selection.head)
  if (element.matches('input, textarea')) return element.getBoundingClientRect()
}

type CaretRect = { left: number; right: number; top: number; bottom: number }
function outsideCaret(caret: CaretRect, area: CaretRect, line: number) {
  return (
    caret.right + line < area.left ||
    caret.left > area.right ||
    caret.bottom < area.top ||
    caret.top > area.bottom
  )
}
function moveStack(stack: HTMLElement, box: DOMRect, area: DOMRect, bottom: boolean) {
  // Start at the current painted position, including a move already in progress.
  const destination = bottom ? area.top : area.bottom - box.height
  const offset = (box.top - destination) / uiZoom.value
  return stack.animate([{ translate: `0 ${offset}px` }, { translate: '0 0' }], {
    duration: 180,
    easing: 'ease-out',
  })
}
// Move the existing stack only on conflict. A newline should not send it back.
function avoidCaret() {
  if (!host || !toasts.value.length) return
  const front = host.querySelector<HTMLElement>('[data-front="true"]')
  const stack = front?.parentElement
  if (!front || !stack) return
  const move = placed && !reducedMotion.value
  placed = true
  if (!editing.value || host.matches(':hover, :focus-within')) return
  const caret = caretRect(editing.value)
  if (!caret || caret.bottom <= caret.top) return
  const area = host.getBoundingClientRect()
  const line = caret.bottom - caret.top
  if (outsideCaret(caret, area, line)) return

  // Reserve a line for typing and include the exposed edges of collapsed toasts.
  const box = front.getBoundingClientRect()
  const gap = Math.abs(parseFloat(stack.style.getPropertyValue('--gap'))) || 0
  const height = box.height + gap * (toasts.value.length - 1) * uiZoom.value + line
  const top = caret.top < area.top + height
  const bottom = caret.bottom > area.bottom - height
  if (top === bottom || bottom === notificationAtTop.value) return
  notificationAtTop.value = bottom
  movement?.cancel()
  if (move) movement = moveStack(stack, box, area, bottom)
}

watch(
  () => toasts.value.length,
  (count) => {
    if (!count) {
      movement?.cancel()
      placed = notificationAtTop.value = false
    }
  },
)
watch([editing, flow.viewport], avoidCaret, { flush: 'post' })
useMutationObserver(cursor, avoidCaret, { attributeFilter: ['style', 'hidden'] })
useMutationObserver(notificationPortal, avoidCaret, {
  childList: true,
  subtree: true,
  attributeFilter: ['data-front'],
})
useResizeObserver(notificationPortal, avoidCaret)
useEventListener(document, ['selectionchange', 'scroll'], avoidCaret, { capture: true })

function show() {
  if (host?.isConnected && !host.matches(':popover-open')) host.showPopover()
}
function relocate() {
  const parent = target.value as HTMLElement & { moveBefore?(node: Node, child: Node | null): void }
  if (!host || !parent.isConnected) return
  if (host.parentElement !== parent) {
    // Reparent the empty portal without restarting descendant animations,
    // focus or popover state. Nuxt UI still owns the toasts and their timers.
    if (host.isConnected && parent.moveBefore) {
      // Initialize a newly mounted modal's CSS animation before adopting the
      // popover; otherwise Chromium restarts its descendants' animations.
      parent.getAnimations()
      parent.moveBefore(host, null)
    } else parent.appendChild(host)
  }
  show()
}
watch(target, relocate, { flush: 'sync' })
onMounted(() => {
  host = document.createElement('div')
  host.className = 'canvas-notification-host'
  host.popover = 'manual'
  host.setAttribute('aria-live', 'off')
  relocate()
  notificationPortal.value = host
})
onBeforeUnmount(() => {
  if (notificationPortal.value === host) notificationPortal.value = undefined
  notificationAtTop.value = false
  host?.remove()
})
useEventListener(document, 'fullscreenchange', () => {
  host?.hidePopover()
  show()
})
</script>

<template><span hidden /></template>

<style>
/* The browser's top layer escapes modal transforms and clipping without
   moving notifications outside the modal's DOM and keyboard focus scope. */
.canvas-notification-host {
  position: fixed;
  --top-gap: calc(
    0.75rem + max(var(--mobile-safe-top, var(--ui-safe-top)), var(--app-header-height, 0px))
  );
  --bottom-gap: max(0.75rem, var(--mobile-safe-bottom, var(--ui-safe-bottom)));
  inset: calc(var(--mobile-top, 0px) + var(--top-gap)) max(0.75rem, var(--ui-safe-right)) auto auto;
  height: calc(
    var(--mobile-height, var(--ui-viewport-height)) - var(--top-gap) - var(--bottom-gap)
  );
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  width: min(24rem, calc(var(--mobile-width, var(--ui-viewport-width)) - 1.5rem));
  overflow: visible;
  color: inherit;
}
.canvas-notification-host:popover-open {
  pointer-events: none;
}
.canvas-notification-host .canvas-notifications {
  position: absolute;
  inset-inline: 0;
  pointer-events: auto;
  width: 100%;
  max-width: none;
}
/* Switching corners must not restart the entrance of an open toast. */
.canvas-notifications > [data-state='open']:not([data-pulsing], [data-swipe]) {
  animation-name: canvas-toast-in;
}
@keyframes canvas-toast-in {
  from {
    transform: translateY(calc(-100 * var(--translate-factor)));
  }
  to {
    transform: var(--transform);
  }
}
@media (prefers-reduced-motion: reduce) {
  .canvas-notifications > [data-state='open'] {
    animation: none;
  }
}
</style>
