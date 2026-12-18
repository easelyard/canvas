<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import { segment, write } from '../../api/api'
import { notify } from '../../composables/notify'
import { useCanvasScene } from '../../composables/canvas/scene/scene'

const { t } = useI18n()
const scene = useCanvasScene()
const { workspace, shell, camera, paging, view } = scene
const fullscreen = camera.navigation.fullscreen
const fitLabel = computed(() =>
  t(
    paging.active.value
      ? 'app.centerWindow'
      : camera.fitsCard.value
        ? 'app.fitWindow'
        : 'app.fitCanvas',
  ),
)
const fitIcon = computed(() =>
  paging.active.value
    ? 'i-lucide-locate-fixed'
    : camera.fitsCard.value
      ? 'i-lucide-focus'
      : 'i-lucide-scan',
)
async function toggleSnap() {
  const canvas = scene.canvas.value
  if (!canvas) return
  try {
    await write(`/api/canvases/${segment(canvas.id)}`, 'PATCH', { snapToGrid: !canvas.snapToGrid })
    await workspace.sync()
  } catch (reason) {
    notify.error(reason)
  }
}
/** Stock toolbar buttons; a switched-on mode is tinted, which a neutral fill on this bar is not. */
const control = (pressed?: boolean) => ({
  color: pressed ? ('primary' as const) : ('neutral' as const),
  variant: pressed ? ('soft' as const) : ('ghost' as const),
  size:
    !shell.sidebarDrawer && paging.active.value && scene.kind.value === 'overview'
      ? ('xs' as const)
      : ('sm' as const),
  square: true,
  'aria-pressed': pressed,
})
</script>

<template>
  <div
    :ref="(element) => (camera.toolbar.value = element as HTMLElement)"
    class="canvas-toolbar"
    role="toolbar"
    :aria-label="t('app.navigation')"
    @focusout.capture="camera.preserveFitTarget"
  >
    <UButton
      v-if="fullscreen && shell.sidebarDrawer"
      v-bind="control()"
      icon="i-lucide-menu"
      :title="t('app.openCanvasList')"
      :aria-label="t('app.openCanvasList')"
      aria-controls="canvas-sidebar"
      :aria-expanded="shell.sidebarOpen"
      @click="shell.sidebarOpen = !shell.sidebarOpen"
    />
    <UButton
      v-bind="control(fullscreen)"
      :icon="fullscreen ? 'i-lucide-shrink' : 'i-lucide-expand'"
      :title="t(fullscreen ? 'app.exitFullscreen' : 'app.fullscreen')"
      :aria-label="t(fullscreen ? 'app.exitFullscreen' : 'app.fullscreen')"
      @click="camera.navigation.toggleFullscreen"
    />
    <template v-if="!fullscreen || !shell.sidebarDrawer || view.navigation">
      <UButton
        v-if="scene.kind.value === 'overview'"
        v-bind="control(paging.overviewPaged.value)"
        icon="i-lucide-gallery-horizontal"
        :title="t('app.pagedBrowsing')"
        :aria-label="t('app.pagedBrowsing')"
        @click="paging.toggle"
      />
      <UButton
        v-if="scene.custom.value"
        v-bind="control(!!scene.canvas.value?.snapToGrid)"
        icon="i-lucide-magnet"
        :title="t('app.snapToGrid')"
        :aria-label="t('app.snapToGrid')"
        @click="toggleSnap"
      />
      <template v-if="paging.active.value">
        <UButton
          v-for="item in paging.directions.value"
          :key="item.direction"
          v-bind="control()"
          :icon="item.icon"
          :title="item.label"
          :aria-label="item.label"
          :disabled="!paging.neighbor(item.direction)"
          @pointerdown.prevent
          @click="paging.move(item.direction)"
        />
      </template>
      <UButton
        v-if="!paging.active.value"
        v-bind="control()"
        icon="i-lucide-zoom-out"
        :title="t('app.zoomOut')"
        :aria-label="t('app.zoomOut')"
        @click="camera.zoomOut"
      />
      <UButton
        v-if="scene.kind.value !== 'working-set'"
        v-bind="control()"
        class="canvas-fit"
        :icon="fitIcon"
        :disabled="!scene.graph.nodes.value.length"
        data-preserve-content-focus
        :title="fitLabel"
        :aria-label="fitLabel"
        @pointerdown.prevent
        @click="camera.fit"
      />
      <UButton
        v-if="!paging.active.value"
        v-bind="control()"
        icon="i-lucide-zoom-in"
        :title="t('app.zoomIn')"
        :aria-label="t('app.zoomIn')"
        @click="camera.zoomIn"
      />
    </template>
  </div>
</template>

<style scoped>
.canvas-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
}
.sidebar .canvas-toolbar {
  border-top: 1px solid var(--scene-line);
  padding: 7px 8px;
  justify-content: space-between;
}
.mobile-layout .canvas-toolbar {
  position: absolute;
  left: max(10px, var(--ui-safe-left));
  bottom: max(10px, var(--ui-safe-bottom));
  z-index: 5;
  max-width: calc(100% - 20px);
  padding: 4px;
  border: 1px solid var(--scene-line);
  border-radius: calc(var(--ui-radius) * 2);
  --mica-base: var(--ui-bg-elevated);
  background-color: var(--ui-bg-elevated);
  box-shadow: var(--float-shadow);
}
</style>
