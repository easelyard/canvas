<script setup lang="ts">
import { computed, ref } from 'vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { contentFontReady } from '../../composables/settings/content-font'
import CanvasMiniMap from './CanvasMiniMap.vue'
import CanvasToolbar from './CanvasToolbar.vue'

const { workspace, view, shell, focus, graph, layout, menus, route, reducedMotion } =
  useCanvasScene()
const visible = computed(() => !workspace.pending && !shell.featurePage && !focus.maximized.value)
const showMap = computed(
  () => visible.value && view.minimap && contentFontReady.value && graph.nodes.value.length > 0,
)
const showBar = computed(
  () =>
    visible.value &&
    (view.navigation || (shell.sidebarDrawer && shell.fullscreen)) &&
    !layout.editing.value,
)
// Keep the same slot when reversing a transition, but release hidden controls.
const barMounted = ref(showBar.value)
const mapMounted = ref(showMap.value)
</script>

<template>
  <div
    class="canvas-controls"
    :inert="!visible || menus.create.value || layout.busy.value || undefined"
  >
    <Transition
      name="control"
      :css="!reducedMotion"
      @before-enter="barMounted = true"
      @after-leave="barMounted = false"
    >
      <div v-show="showBar" class="control" :inert="!showBar">
        <CanvasToolbar v-if="barMounted" />
      </div>
    </Transition>
    <Transition
      name="control"
      :css="!reducedMotion"
      @before-enter="mapMounted = true"
      @after-leave="mapMounted = false"
    >
      <div v-show="showMap" class="control" :inert="!showMap">
        <CanvasMiniMap v-if="mapMounted" :key="route.canvasId.value" />
      </div>
    </Transition>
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
/* Collapse the slot without resizing the minimap's drawing surface. */
.control {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, var(--track, 1fr));
  align-items: end;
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
  background: linear-gradient(var(--ui-border) 0 0) top / 100% 1px no-repeat var(--surface);
  z-index: 9;
}
.sidebar-drawer:not(.mobile-layout) .control {
  grid-template-columns: minmax(0, var(--track, 1fr));
}
.sidebar-drawer:not(.mobile-layout) .control > * {
  margin: 5px 3px 4px;
}
.sidebar-drawer:not(.mobile-layout) .control > .canvas-toolbar {
  width: max-content;
  max-width: calc(var(--ui-viewport-width) - 8px);
}
/* Keep the fading controls visible over the incoming feature page. */
.mobile-layout .control-leave-active {
  z-index: 9;
}
.control-enter-active,
.control-leave-active {
  transition:
    opacity var(--duration) ease-out,
    grid-template-columns var(--duration) ease-out,
    grid-template-rows var(--duration) ease-out;
}
.app-shell:not(.mobile-layout) .control:is(.control-enter-active, .control-leave-active) {
  overflow: clip;
}
.control-enter-from,
.control-leave-to {
  opacity: 0;
  --track: 0fr;
}
</style>
