<script setup lang="ts">
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { contentFontReady } from '../../composables/settings/content-font'
import ExpandedCard from './ExpandedCard.vue'
import { computed } from 'vue'
const { focus } = useCanvasScene()
const expanded = computed(() => focus.terminal.value ?? focus.card.value)
</script>

<template>
  <div
    v-if="contentFontReady && focus.maximized.value"
    :ref="(element) => (focus.overlay.value = element as HTMLElement)"
    class="focus-overlay"
    :class="{ 'card-focus-overlay': focus.card.value }"
  >
    <ExpandedCard
      v-if="expanded"
      :key="expanded.id"
      :node="expanded"
      :source="focus.source.value"
    />
  </div>
</template>

<style scoped>
.focus-overlay {
  position: fixed;
  inset: var(--window-controls-height) 0 0;
  z-index: 30;
  padding: 1rem;
  background: var(--ui-bg-muted);
}
.card-focus-overlay > :deep(.canvas-card) {
  box-shadow: none;
}
.mobile-layout .focus-overlay {
  padding: 0 var(--ui-safe-right) 0 var(--ui-safe-left);
}
.mobile-layout .focus-overlay > :deep(.canvas-card) {
  border-radius: 0;
  box-shadow: none;
}
/* A terminal's keys keep clear of the home indicator themselves. */
.mobile-layout .card-focus-overlay > :deep(.canvas-card) {
  padding-bottom: var(--mobile-safe-bottom);
}
</style>
