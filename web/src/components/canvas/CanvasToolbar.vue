<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import ActualSizeIcon from '../ActualSizeIcon.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import ToolTransition from '../ToolTransition.vue'
import { segment, write } from '../../api/api'
import { notify } from '../../composables/notify'
import { useCanvasScene } from '../../composables/canvas/scene/scene'

const { t } = useI18n()
const scene = useCanvasScene()
const { workspace, shell, camera, paging, view } = scene
const fitLabel = computed(() => t(camera.fitsCard.value ? 'app.fitWindow' : 'app.fitCanvas'))
const fitIcon = computed(() => (camera.fitsCard.value ? 'i-lucide-focus' : 'i-lucide-scan'))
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
const control = (title: string, pressed?: boolean) => ({
  title,
  'aria-label': title,
  color: pressed ? ('primary' as const) : ('neutral' as const),
  variant: pressed ? ('soft' as const) : ('ghost' as const),
  size: 'sm' as const,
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
    <ToolTransition anchor="left">
      <UButton
        v-if="shell.fullscreen && shell.sidebarDrawer"
        key="menu"
        v-bind="control(t('app.openCanvasList'))"
        icon="i-lucide-menu"
        aria-controls="canvas-sidebar"
        :aria-expanded="shell.sidebarOpen"
        @click="shell.sidebarOpen = !shell.sidebarOpen"
      />
      <UButton
        key="fullscreen"
        v-bind="
          control(t(shell.fullscreen ? 'app.exitFullscreen' : 'app.fullscreen'), shell.fullscreen)
        "
        :icon="shell.fullscreen ? 'i-lucide-shrink' : 'i-lucide-expand'"
        @click="camera.navigation.toggleFullscreen"
      />
      <template v-if="!shell.fullscreen || !shell.sidebarDrawer || view.navigation">
        <UButton
          v-if="scene.kind.value === 'overview'"
          key="paged"
          class="canvas-paging"
          v-bind="control(t('app.pagedBrowsing'), paging.overviewPaged.value)"
          icon="i-lucide-gallery-horizontal"
          @click="paging.toggle"
        />
        <UButton
          v-if="scene.custom.value"
          key="snap"
          v-bind="control(t('app.snapToGrid'), !!scene.canvas.value?.snapToGrid)"
          icon="i-lucide-magnet"
          @click="toggleSnap"
        />
        <template v-if="paging.active.value">
          <UButton
            v-for="item in paging.directions.value"
            :key="item.direction"
            v-bind="control(item.label)"
            :icon="item.icon"
            :disabled="!paging.neighbor(item.direction)"
            @pointerdown.prevent
            @click="paging.move(item.direction)"
          />
        </template>
        <UButton
          v-if="!paging.active.value"
          key="zoom-out"
          v-bind="control(t('app.zoomOut'))"
          icon="i-lucide-zoom-out"
          @click="camera.zoomOut"
        />
        <UButton
          v-if="!paging.active.value"
          key="fit"
          v-bind="control(fitLabel)"
          class="canvas-fit"
          :icon="fitIcon"
          :disabled="!scene.graph.nodes.value.length"
          @pointerdown.prevent
          @click="camera.fit"
        />
        <UButton
          v-if="!paging.active.value"
          key="actual"
          v-bind="control(t('app.actualSize'))"
          class="canvas-actual"
          :icon="ActualSizeIcon"
          :disabled="!scene.graph.nodes.value.length"
          @click="camera.actualSize"
        />
        <UButton
          v-if="!paging.active.value"
          key="zoom-in"
          v-bind="control(t('app.zoomIn'))"
          icon="i-lucide-zoom-in"
          @click="camera.zoomIn"
        />
      </template>
    </ToolTransition>
  </div>
</template>

<style scoped>
.canvas-toolbar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.25rem;
}
.sidebar .canvas-toolbar {
  border-top: 1px solid var(--scene-line);
  padding: 0.5rem 0.5rem;
}
/* Reserve the wider set of tools so both modes share one stable size. */
.sidebar-drawer .canvas-toolbar:has(.canvas-paging) {
  min-width: min(16rem, calc(var(--ui-viewport-width) - 0.5rem));
}
.mobile-layout .canvas-toolbar:has(.canvas-paging) {
  min-width: min(22rem, 100% - 1.25rem);
}
.canvas-toolbar > button {
  /* One row: where the interface scale leaves less room, the tools share it. */
  flex: 1 1 auto;
  width: 2.5rem;
  min-width: 0;
  padding-inline: 0;
  justify-content: center;
}
.mobile-layout .canvas-toolbar {
  position: absolute;
  left: max(0.75rem, var(--ui-safe-left));
  bottom: max(0.75rem, var(--ui-safe-bottom));
  z-index: 5;
  max-width: calc(100% - 1.25rem);
  padding: 0.25rem;
  border: 1px solid var(--scene-line);
  border-radius: calc(var(--ui-radius) * 2);
  --mica-base: var(--ui-bg-elevated);
  background-color: var(--ui-bg-elevated);
  box-shadow: var(--float-shadow);
}
</style>
