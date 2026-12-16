<script setup lang="ts">
import { computed, ref, useTemplateRef, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { VueFlow } from '@vue-flow/core'
import { useResizeObserver } from '@vueuse/core'
import UButton from '@nuxt/ui/components/Button.vue'
import UEmpty from '@nuxt/ui/components/Empty.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import AssetNode from '../files/AssetNode.vue'
import { noteColor, statusColor } from '../../utils/status'
import NoteNode from '../notes/NoteNode.vue'
import { contentFontReady } from '../../composables/settings/content-font'
import TerminalNode from '../terminal/TerminalNode.vue'
import { useBackgroundUrl } from '../../composables/workspace/backgrounds'
import { useDnd } from '../../composables/workspace/dnd'
import { uiZoom } from '../../composables/ui-scale'
import { needsAttention } from '../../utils/workspace/canvas-status'
import { editConnection } from '../../composables/workspace/dialogs'
import CanvasFileDrop from './CanvasFileDrop.vue'
import CanvasMiniMap from './CanvasMiniMap.vue'
import CanvasToolbar from './CanvasToolbar.vue'
import GroupNode from './GroupNode.vue'
import OverviewCreateNode from './OverviewCreateNode.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import type { Node } from '@vue-flow/core'
import type { GraphNodeType } from '../../composables/canvas/scene/graph'

// The graph itself: cards on a pannable surface, with its minimap, toolbar and empty states.
const { t } = useI18n()
const scene = useCanvasScene()
const { workspace, shell, view, camera, graph, layout, paging, focus, morph } = scene
const { nodes, getViewport } = scene.flow
const navigation = camera.navigation
const fileDrop = useTemplateRef('fileDrop')
/** A quieted terminal is not reported on the minimap either; its card keeps the real details. */
const dnd = useDnd()

/** Every canvas has its own background. */
const background = computed(() =>
  scene.kind.value === 'custom'
    ? scene.canvas.value?.background
    : workspace.systemBackgrounds[scene.kind.value],
)
const { url: backgroundUrl, material } = useBackgroundUrl(() => background.value?.url, {
  material: true,
})
// What covers a card shows: the wallpaper as seen through the canvas, where the cover is.
watchEffect(() => {
  scene.mica.wallpaper.value = background.value
    ? { material: material.value, opacity: background.value.opacity }
    : undefined
})
defineExpose({ fileDrop })

// On a desktop the minimap stands on the bar at the bottom left, clear of the cards' header
// actions and the notices at the bottom right: the toolbar, or while the layout is edited, its
// bar. Both wrap and scale with the interface, so the minimap is placed where the bar is; with
// neither, it takes the toolbar's place.
const MINIMAP_GAP = 8
const editBar = useTemplateRef('editBar')
const minimapBase = computed(() => camera.toolbar.value || editBar.value || undefined)
const minimapPlace = ref<Record<string, string>>({})
function placeMinimap() {
  const surface = navigation.surface.value,
    base = minimapBase.value
  if (!surface || !base) return void (minimapPlace.value = {})
  const stage = surface.getBoundingClientRect(),
    bar = base.getBoundingClientRect()
  minimapPlace.value = {
    '--minimap-left': `${bar.left - stage.left}px`,
    '--minimap-bottom': `${stage.bottom - bar.top + MINIMAP_GAP}px`,
  }
}
useResizeObserver(minimapBase, placeMinimap)
watch([minimapBase, uiZoom], placeMinimap, { flush: 'post' })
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
const pageId = (node: Node) => `${node.data.runtimeId}/${node.data.windowId}`
/** A node by its kind, so a check against a kind that no longer exists does not compile. */
type GraphNode = Node & { type: GraphNodeType }
function minimapClass(node: GraphNode) {
  if (node.type === 'terminal')
    return [
      'minimap-card minimap-window',
      node.data.statusFresh &&
        !dnd.windowMuted(node.data.runtimeId, node.data.windowId) &&
        needsAttention(node.data.status) &&
        'minimap-pulse',
      paging.active.value && paging.current.value?.id === pageId(node) && 'minimap-current',
    ]
      .filter(Boolean)
      .join(' ')
  return node.type === 'note' || node.type === 'asset' ? 'minimap-card' : 'minimap-decoration'
}
function minimapColor(node: GraphNode) {
  if (node.type === 'terminal')
    return statusColor(
      dnd.windowMuted(node.data.runtimeId, node.data.windowId) ? 'unknown' : node.data.status,
    )
  if (node.type === 'note') return noteColor(node.data.color)
  return node.type === 'asset' ? 'var(--asset-color)' : 'transparent'
}
</script>

<template>
  <div
    :ref="(element) => (navigation.surface.value = element as HTMLElement)"
    :inert="scene.menus.create.value || layout.busy.value || undefined"
    class="graph-wrap"
    :class="[
      {
        'has-background': background,
        paged: paging.active.value,
        'layout-editing': layout.editing.value,
      },
      morph.state.value && `canvas-morph-${morph.state.value.phase}`,
    ]"
    :style="[
      scene.mica.style.value,
      minimapPlace,
      morph.state.value && { '--canvas-morph-shift': `${morph.state.value.shift}px` },
    ]"
    :data-page-window="paging.active.value ? paging.current.value?.id : undefined"
    :data-controls="scene.controls.state.value"
    @focusout.capture="camera.preserveFitTarget"
    @mousedown.capture="camera.guardMiddleDrag"
    @wheel.capture="navigation.wheel"
    @touchstart.capture="navigation.touchStart"
    @touchmove.capture="navigation.touchMove"
    @touchend.capture="navigation.touchEnd"
    @touchcancel.capture="navigation.touchCancel"
    @click.capture="navigation.click"
  >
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
      class="canvas-background"
      :src="backgroundUrl"
      :style="{ opacity: background.opacity }"
      alt=""
      aria-hidden="true"
    />
    <span id="canvas-card-select-help" hidden>{{ t('app.cardSelectHelp') }}</span>
    <span id="canvas-card-move-help" hidden>{{ t('app.cardMoveHelp') }}</span>
    <div
      v-if="layout.editing.value"
      ref="editBar"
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
        @move-end="camera.save()"
        @init="camera.restore"
        @nodes-initialized="camera.nodesInitialized"
        @nodes-change="layout.change"
      >
        <template #node-terminal="nodeProps"><TerminalNode v-bind="nodeProps" /></template>
        <template #node-note="nodeProps"><NoteNode v-bind="nodeProps" /></template>
        <template #node-asset="nodeProps"><AssetNode v-bind="nodeProps" /></template>
        <template #node-group="nodeProps"><GroupNode v-bind="nodeProps" /></template>
        <template #node-create="nodeProps"><OverviewCreateNode v-bind="nodeProps" /></template>
        <CanvasMiniMap
          v-if="view.minimap"
          :ref="(element) => (camera.minimap.value = element as { $el: HTMLElement })"
          :aria-label="t('app.windowNavigation')"
          :width="shell.mobile ? 96 : 150"
          :height="shell.mobile ? 64 : 98"
          :position="shell.mobile ? 'top-right' : 'bottom-left'"
          :node-class-name="(node) => minimapClass(node as GraphNode)"
          :node-color="(node) => minimapColor(node as GraphNode)"
          :node-stroke-width="0"
          :pannable="!paging.active.value"
          :zoomable="!shell.mobile && !paging.active.value"
          @node-click="camera.showFromMinimap"
        />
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
      v-if="navigation.fullscreen.value && !view.navigation && !focus.terminal.value"
      class="absolute left-[max(10px,var(--ui-safe-left))] top-[max(10px,var(--ui-safe-top))] z-[5]"
      icon="i-lucide-minimize"
      color="neutral"
      variant="subtle"
      size="xl"
      :title="t('app.exitFullscreen')"
      :aria-label="t('app.exitFullscreen')"
      @click="navigation.exitFullscreen"
    />
    <CanvasToolbar
      v-if="!workspace.pending && view.navigation && !focus.terminal.value && !layout.editing.value"
    />
  </div>
</template>

<style scoped>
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
