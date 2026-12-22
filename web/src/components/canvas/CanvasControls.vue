<script setup lang="ts">
import { computed } from 'vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { contentFontReady } from '../../composables/settings/content-font'
import CanvasMiniMap from './CanvasMiniMap.vue'
import CanvasToolbar from './CanvasToolbar.vue'
import ControlSlide from './ControlSlide.vue'

const { workspace, view, shell, focus, graph, layout, menus, route, presence } = useCanvasScene()
const visible = computed(() => !workspace.pending && !shell.featurePage && !focus.maximized.value)
const showMap = computed(
  () =>
    (view.minimap || !!presence.previewed.value) &&
    contentFontReady.value &&
    graph.nodes.value.length > 0,
)
const showBar = computed(
  () => (view.navigation || (shell.sidebarDrawer && shell.fullscreen)) && !layout.editing.value,
)
</script>

<template>
  <ControlSlide :open="visible">
    <div class="canvas-controls" :inert="menus.create.value || layout.busy.value || undefined">
      <ControlSlide :open="showBar" class="control">
        <CanvasToolbar />
      </ControlSlide>
      <ControlSlide :open="showMap" class="control">
        <CanvasMiniMap :key="route.canvasId.value" />
      </ControlSlide>
    </div>
  </ControlSlide>
</template>

<style scoped>
.canvas-controls {
  display: flex;
}
.sidebar .canvas-controls {
  flex-direction: column-reverse;
}
.mobile-layout .canvas-controls {
  display: contents;
}
/* With no fixed sidebar, keep the keyboard controls just below the graph. */
.sidebar-drawer:not(.mobile-layout) .canvas-controls {
  align-items: center;
  flex-wrap: wrap-reverse;
  justify-content: center;
  flex-direction: row-reverse;
  background-color: var(--surface);
  position: relative;
  z-index: 9;
}
.sidebar-drawer:not(.mobile-layout) .canvas-controls::before {
  content: '';
  position: absolute;
  inset: 0 0 auto;
  border-top: 1px solid var(--scene-line);
}
.sidebar-drawer:not(.mobile-layout) .control {
  grid-template-columns: minmax(0, var(--track));
}
.sidebar-drawer:not(.mobile-layout) .control > * {
  margin: 0.25rem 0.25rem 0.25rem;
}
.sidebar-drawer:not(.mobile-layout) .control > .canvas-toolbar {
  width: max-content;
  max-width: calc(var(--ui-viewport-width) - 0.5rem);
}
</style>
