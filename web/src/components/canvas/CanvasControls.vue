<script setup lang="ts">
import { computed } from 'vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { contentFontReady } from '../../composables/settings/content-font'
import CanvasMiniMap from './CanvasMiniMap.vue'
import CanvasToolbar from './CanvasToolbar.vue'

const { workspace, view, shell, focus, graph, layout, menus, route } = useCanvasScene()
const showMap = computed(() => view.minimap && contentFontReady.value && graph.nodes.value.length)
const showBar = computed(
  () => (view.navigation || (shell.sidebarDrawer && shell.fullscreen)) && !layout.editing.value,
)
</script>

<template>
  <div
    v-if="
      !workspace.pending && !shell.featurePage && !focus.maximized.value && (showBar || showMap)
    "
    class="canvas-controls"
    :inert="menus.create.value || layout.busy.value || undefined"
  >
    <CanvasToolbar v-if="showBar" />
    <CanvasMiniMap v-if="showMap" :key="route.canvasId.value" />
  </div>
</template>

<style scoped>
.canvas-controls {
  display: flex;
}
.sidebar .canvas-controls {
  flex: none;
  flex-direction: column-reverse;
}
.mobile-layout .canvas-controls {
  display: contents;
}
/* With no fixed sidebar, keep the keyboard controls just below the graph. */
.sidebar-drawer:not(.mobile-layout) .canvas-controls {
  align-items: center;
  gap: 6px;
  flex-wrap: wrap-reverse;
  justify-content: center;
  flex-direction: row-reverse;
  background: var(--surface);
  border-top: 1px solid var(--ui-border);
  padding: 4px;
  z-index: 5;
}
</style>
