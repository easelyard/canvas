<script setup lang="ts">
import { computed, useTemplateRef, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { VueFlow } from '@vue-flow/core'
import UButton from '@nuxt/ui/components/Button.vue'
import UEmpty from '@nuxt/ui/components/Empty.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import AutomationBanner from '../workspace/AutomationBanner.vue'
import { useAutomationEdit } from '../../composables/workspace/automation'
import AssetNode from '../files/AssetNode.vue'
import NoteNode from '../notes/NoteNode.vue'
import { contentFontReady } from '../../composables/settings/content-font'
import TerminalNode from '../terminal/TerminalNode.vue'
import { useBackgroundUrl } from '../../composables/workspace/backgrounds'
import { editConnection } from '../../composables/workspace/dialogs'
import CanvasFileDrop from './CanvasFileDrop.vue'
import GroupNode from './GroupNode.vue'
import OverviewCreateNode from './OverviewCreateNode.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'

// The graph itself: cards on a pannable surface, with its editor and empty states.
const { t } = useI18n()
const scene = useCanvasScene()
const { workspace, shell, view, camera, graph, layout, paging, focus } = scene
const { nodes, getViewport } = scene.flow
const navigation = camera.navigation
const arrangement = useAutomationEdit('canvas', () => scene.route.canvasId.value)
const fileDrop = useTemplateRef('fileDrop')

/** Every canvas has its own background. */
const background = computed(() =>
  scene.kind.value === 'custom'
    ? scene.canvas.value?.background
    : workspace.systemBackgrounds[scene.kind.value],
)
const opacity = computed(() => (background.value?.opacity ?? 0) * view.micaStrength)
const { url: backgroundUrl, material } = useBackgroundUrl(
  () => background.value?.url,
  () => opacity.value > 0,
)
watchEffect(() => {
  scene.mica.wallpaper.value = material.value
    ? { material: material.value, opacity: opacity.value }
    : undefined
})
defineExpose({ fileDrop })

const status = computed(() =>
  workspace.pending ||
  (!contentFontReady.value && (nodes.value.length || focus.maximized.value)) ||
  (!nodes.value.length && workspace.undiscoveredRuntimes.length)
    ? workspace.loadFailure
      ? 'failed'
      : 'loading'
    : undefined,
)
/** Why there is nothing to show, and the one thing to do about it. */
const empty = computed(() => {
  if (status.value || nodes.value.length) return
  if (scene.kind.value === 'working-set')
    return { icon: 'i-lucide-clock-fading', title: t('app.noWindows') }
  if (scene.custom.value)
    return {
      icon: 'i-lucide-layout-dashboard',
      title: t('app.emptyCanvas'),
      action: {
        label: t('app.addWindows'),
        icon: 'i-lucide-layers',
        onClick: () => {
          const canvas = scene.canvas.value
          if (canvas) void scene.dialogs.addWindows({ canvas })
        },
      },
    }
  if (workspace.allWindows.length && view.filtered)
    return {
      icon: 'i-lucide-list-filter',
      title: t('app.noMatchingWindows'),
      action: {
        label: t('app.clearFilters'),
        color: 'neutral' as const,
        variant: 'subtle' as const,
        onClick: view.clearFilters,
      },
    }
  return workspace.connections.length
    ? {
        icon: 'i-lucide-server',
        title: t('app.noWindows'),
        action: {
          label: t('app.connections'),
          icon: 'i-lucide-server',
          onClick: () => {
            shell.connectionsOpen = true
          },
        },
      }
    : {
        icon: 'i-lucide-server',
        title: t('app.noConnections'),
        action: {
          label: t('app.addConnection'),
          icon: 'i-lucide-plus',
          onClick: () => void editConnection(),
        },
      }
})
</script>

<template>
  <div
    :ref="(element) => (navigation.surface.value = element as HTMLElement)"
    :inert="!!shell.featurePage || scene.menus.create.value || layout.busy.value || undefined"
    class="graph-wrap"
    :class="{
      'has-background': background,
      paged: paging.active.value,
      'pan-ready': navigation.panReady.value,
      panning: !!navigation.panning.value,
      'layout-editing': layout.editing.value,
    }"
    :data-page-window="paging.active.value ? paging.current.value?.id : undefined"
    @focusout.capture="camera.preserveFitTarget"
    @mousedown.capture="camera.guardMiddleDrag"
    @wheel.capture="navigation.wheel"
    @pointermove="navigation.panMove"
    @lostpointercapture.self="navigation.endPan"
    @touchstart.capture="navigation.touchStart"
    @touchmove.capture="navigation.touchMove"
    @touchend.capture="navigation.touchEnd"
    @touchcancel.capture="navigation.touchCancel"
    @click.capture="navigation.click"
  >
    <AutomationBanner v-if="arrangement" :edit="arrangement" />
    <CanvasFileDrop
      v-if="!layout.editing.value"
      ref="fileDrop"
      :canvas-id="scene.custom.value ? scene.canvas.value?.id : scene.route.canvasId.value"
      :canvas-name="scene.name.value"
      :enabled="view.features.includes('assets')"
      :get-viewport="getViewport"
      :open-asset="(id) => void scene.reveal.openAssetPage(id)"
    />
    <img
      v-if="background && backgroundUrl"
      :key="backgroundUrl"
      class="canvas-background"
      :src="backgroundUrl"
      :style="{ '--wallpaper-opacity': background.opacity }"
      alt=""
      aria-hidden="true"
    />
    <span id="canvas-card-select-help" hidden>{{ t('app.cardSelectHelp') }}</span>
    <span id="canvas-card-move-help" hidden>{{ t('app.cardMoveHelp') }}</span>
    <div
      v-if="layout.editing.value"
      class="layout-edit-bar"
      role="toolbar"
      :aria-label="t('app.layoutEdit')"
    >
      <span class="me-auto text-sm">{{ t('app.layoutEdit') }}</span>
      <span v-if="layout.error.value" class="max-w-[45%] text-xs text-error" role="alert">
        {{ layout.error.value }}
      </span>
      <UButton
        color="neutral"
        variant="outline"
        size="xl"
        :disabled="layout.busy.value"
        @click="layout.discard"
      >
        {{ t('common.cancel') }}
      </UButton>
      <UButton size="xl" :loading="layout.busy.value" @click="layout.apply">
        {{ t('app.layoutApply') }}
      </UButton>
    </div>
    <div class="canvas-layout-layer absolute inset-0">
      <!-- A maximized card takes the terminal views with it, so the graph steps aside. -->
      <VueFlow
        v-if="contentFontReady && nodes.length && !focus.maximized.value"
        :key="graph.key.value"
        :style="{ '--card-resize-hit': `${8 / Math.min(getViewport().zoom, 1)}px` }"
        :snap-to-grid="false"
        :apply-default="false"
        :min-zoom="0.08"
        :max-zoom="2"
        :nodes-connectable="false"
        :nodes-draggable="scene.custom.value && (!shell.mobile || layout.editing.value)"
        :elements-selectable="!shell.mobile"
        :zoom-on-double-click="false"
        :zoom-on-scroll="false"
        :zoom-on-pinch="false"
        :pan-on-scroll="false"
        :delete-key-code="null"
        :selection-key-code="null"
        :pan-on-drag="!shell.mobile && !paging.active.value"
        :pan-activation-key-code="paging.active.value ? null : 'Space'"
        :prevent-scrolling="true"
        @pane-click="layout.selected.value = ''"
        @node-drag-start="layout.dragStart"
        @node-drag="layout.snapDrag"
        @node-drag-stop="layout.dragStop"
        @move-start="camera.halt()"
        @move-end="camera.landed()"
        @init="camera.restore()"
        @nodes-initialized="camera.nodesInitialized"
        @nodes-change="layout.change"
      >
        <template #node-terminal="{ id, data }"><TerminalNode :id="id" :data="data" /></template>
        <template #node-note="{ id, data }"><NoteNode :id="id" :data="data" /></template>
        <template #node-asset="{ id, data }"><AssetNode :id="id" :data="data" /></template>
        <template #node-group="{ data }"><GroupNode :data="data" /></template>
        <template #node-create="{ id, data }">
          <OverviewCreateNode :id="id" :data="data" />
        </template>
      </VueFlow>
      <div
        v-if="status"
        class="absolute inset-0 flex items-center justify-center gap-3 text-sm text-muted"
        :class="{ 'flex-col': status === 'failed' }"
        role="status"
      >
        <template v-if="status === 'failed'">
          <span
            :title="
              workspace.loadFailure instanceof Error ? workspace.loadFailure.message : undefined
            "
          >
            {{ t('app.loadFailed') }}
          </span>
          <UButton color="neutral" variant="subtle" @click="workspace.load">
            {{ t('common.retry') }}
          </UButton>
        </template>
        <template v-else>
          <UIcon name="i-lucide-loader-circle" class="size-3.5 shrink-0 motion-safe:animate-spin" />
          {{ t('common.loading') }}
        </template>
      </div>
      <UEmpty
        v-else-if="empty"
        class="empty-state absolute inset-0"
        variant="naked"
        :icon="empty.icon"
        :title="empty.title"
        :actions="empty.action ? [empty.action] : undefined"
      />
    </div>
    <UButton
      v-if="
        navigation.fullscreen.value &&
        !shell.sidebarDrawer &&
        !view.navigation &&
        !focus.terminal.value
      "
      class="absolute left-[max(10px,var(--ui-safe-left))] top-[max(10px,var(--ui-safe-top))] z-[5]"
      icon="i-lucide-minimize"
      color="neutral"
      variant="subtle"
      size="xl"
      :title="t('app.exitFullscreen')"
      :aria-label="t('app.exitFullscreen')"
      @click="navigation.exitFullscreen"
    />
  </div>
</template>

<style scoped>
.pan-ready :deep(.vue-flow *) {
  cursor: grab !important;
}
.panning,
.panning :deep(.vue-flow *) {
  cursor: grabbing !important;
}
.layout-edit-bar {
  position: absolute;
  inset: auto 12px 12px;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-elevated);
  zoom: var(--ui-zoom);
}
</style>
