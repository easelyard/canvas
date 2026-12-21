<script setup lang="ts">
import { useReducedMotion } from '../composables/reduced-motion'

// Pin leaving tools to the stationary edge while the remaining tools slide into place.
// Header actions align right and the floating canvas toolbar aligns left.
const { still, anchor = 'right' } = defineProps<{ still?: boolean; anchor?: 'left' | 'right' }>()
const reduced = useReducedMotion()

// Vue removes siblings in sequence. Measure them together before the first one leaves flex layout.
const boxes = new Map<Element, { x: number; top: number; width: number }>()
function pin(element: Element) {
  if (still || reduced.value || !element.parentElement) return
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
function unpin(element: Element) {
  const item = element as HTMLElement
  item.style.removeProperty(anchor)
  item.style.removeProperty('top')
  item.style.removeProperty('width')
}
</script>

<template>
  <TransitionGroup
    :name="reduced || still ? '' : 'tool'"
    :css="!reduced && !still"
    @before-leave="pin"
    @leave-cancelled="unpin"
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
  transform: translateY(3px);
}
.tool-leave-active {
  position: absolute;
  pointer-events: none;
}
</style>
