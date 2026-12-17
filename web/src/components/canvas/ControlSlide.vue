<script setup lang="ts">
import { ref } from 'vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'

const { open } = defineProps<{ open: boolean }>()
const { reducedMotion } = useCanvasScene()
// Keep the sliding edge in place on reversal. Release its contents once fully closed.
const mounted = ref(open)
</script>

<template>
  <Transition
    name="slide"
    :css="!reducedMotion"
    @before-enter="mounted = true"
    @after-leave="mounted = false"
  >
    <div v-show="open" class="slide" :inert="!open">
      <slot v-if="mounted" />
    </div>
  </Transition>
</template>

<style scoped>
.slide {
  --track: 1fr;
  display: grid;
  flex: none;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, var(--track));
  align-items: start;
}
.slide-enter-active,
.slide-leave-active {
  transition:
    grid-template-columns var(--duration) ease-out,
    grid-template-rows var(--duration) ease-out,
    opacity var(--duration) ease-out;
}
.app-shell:not(.mobile-layout) .slide:is(.slide-enter-active, .slide-leave-active) {
  overflow: clip;
}
.slide-enter-from,
.slide-leave-to {
  --track: 0fr;
}
.sidebar-drawer .slide:is(.slide-enter-from, .slide-leave-to) {
  opacity: 0;
}
.mobile-layout .slide-leave-active {
  z-index: 9;
}
</style>
