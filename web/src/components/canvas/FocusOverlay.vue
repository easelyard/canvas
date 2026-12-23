<script setup lang="ts">
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { contentFontReady } from '../../composables/settings/content-font'
import AssetNode from '../files/AssetNode.vue'
import NoteNode from '../notes/NoteNode.vue'
import TerminalNode from '../terminal/TerminalNode.vue'

// The maximized card, over the canvas it came from.
const { focus, graph } = useCanvasScene()
</script>

<template>
  <div
    v-if="contentFontReady && focus.maximized.value"
    :ref="(element) => (focus.overlay.value = element as HTMLElement)"
    class="focus-overlay"
    :class="{ 'card-focus-overlay': focus.card.value }"
  >
    <TerminalNode
      v-if="focus.terminal.value"
      :id="focus.terminal.value.id"
      :key="focus.terminal.value.id"
      :data="{ ...graph.terminalData(focus.terminal.value), focus: true }"
    />
    <NoteNode
      v-else-if="focus.card.value?.type === 'note'"
      :id="focus.card.value.id"
      :key="focus.card.value.id"
      :data="graph.noteData(focus.card.value, true)"
    />
    <AssetNode
      v-else-if="focus.card.value?.type === 'asset'"
      :id="focus.card.value.id"
      :key="`asset:${focus.card.value.id}`"
      :data="graph.assetData(focus.card.value, true)"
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
