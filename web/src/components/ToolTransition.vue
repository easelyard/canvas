<script setup lang="ts">
import { computed } from 'vue'
import { useCardWindow } from '../composables/document-focus'
import { useReducedMotion } from '../composables/reduced-motion'

// Pin leaving tools to the stationary edge while the remaining tools slide into place.
// Header actions align right and the floating canvas toolbar aligns left.
const {
  still,
  fade,
  anchor = 'right',
} = defineProps<{
  still?: boolean
  /** Tools only fade: one that changes its width, as a loading button does, moves nothing. */
  fade?: boolean
  anchor?: 'left' | 'right'
}>()
const reduced = useReducedMotion()
// Vue advances transitions on the main window's frames, which stop while its tab is hidden.
const detached = useCardWindow() !== window
const instant = computed(() => still || detached || reduced.value)

// Vue removes siblings in sequence. Measure them together before the first one leaves flex layout.
const boxes = new Map<Element, { x: number; top: number; width: number }>()
function pin(element: Element) {
  if (instant.value || !element.parentElement) return
  if (!boxes.size) {
    const row = element.parentElement
    for (const item of row.children) {
      if (!(item instanceof HTMLElement)) continue
      const x =
        anchor === 'left' ? item.offsetLeft : row.clientWidth - item.offsetLeft - item.offsetWidth
      boxes.set(item, { x, top: item.offsetTop, width: item.offsetWidth })
    }
    queueMicrotask(() => boxes.clear())
  }
  const box = boxes.get(element)
  if (!box) return
  Object.assign((element as HTMLElement).style, {
    [anchor]: `${box.x}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
  })
}
</script>

<template>
  <TransitionGroup
    :name="instant ? '' : 'tool'"
    :move-class="fade ? 'tool-still' : undefined"
    :css="!instant"
    @before-leave="pin"
  >
    <slot />
  </TransitionGroup>
</template>

<style>
.tool-move {
  transition: transform var(--duration) ease-out;
}
.tool-enter-active,
.tool-leave-active {
  transition:
    opacity var(--duration) ease-out,
    transform var(--duration) ease-out;
}
.tool-enter-from,
.tool-leave-to {
  opacity: 0;
  transform: translateY(0.25rem);
}
.tool-leave-active {
  position: absolute;
  pointer-events: none;
}
</style>
