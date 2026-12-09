<script setup lang="ts">
import { useReducedMotion } from '../composables/reduced-motion'

// A row of tools whose members come and go: one that leaves fades where it stands while the rest
// slide to their new places, and one that comes fades in. Rows of tools that change with what they
// act on (a header's shortcuts, a file's text tools, the touch keyboard's) use this one motion. The
// row is its parent's: this adds no element, so its children are the row's items. A leaving tool
// keeps its painted box (absolute, so the others can take its place), which needs a positioned
// row. It keeps its distance from the row's end: a header's tools sit at its end, and their row
// narrows from the start as one leaves. A row whose tools fold away for lack of room (a touch
// header) is `still`: a folding tool goes at once, never lingering over the camera's place.
defineProps<{ still?: boolean }>()
const reduced = useReducedMotion()

function pin(element: Element) {
  const item = element as HTMLElement
  const row = item.offsetParent as HTMLElement | null
  Object.assign(item.style, {
    right: `${(row?.clientWidth ?? 0) - item.offsetLeft - item.offsetWidth}px`,
    top: `${item.offsetTop}px`,
    width: `${item.offsetWidth}px`,
  })
}
function unpin(element: Element) {
  const item = element as HTMLElement
  item.style.removeProperty('right')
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
