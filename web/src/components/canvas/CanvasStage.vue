<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { VueFlow } from '@xyflow/vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UEmpty from '@nuxt/ui/components/Empty.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import AutomationBanner from '../automation/AutomationBanner.vue'
import { useAutomationEdit } from '../../composables/automation/automation'
import AssetNode from '../files/AssetNode.vue'
import NoteNode from '../notes/NoteNode.vue'
import { contentFontReady } from '../../composables/settings/content-font'
import TerminalNode from '../terminal/TerminalNode.vue'
import { editConnection } from '../../composables/connections/dialogs'
import CanvasFileDrop from './CanvasFileDrop.vue'
import GroupNode from './GroupNode.vue'
import OverviewCreateNode from './OverviewCreateNode.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'

// The graph itself: cards on a pannable surface, with its editor and empty states.
const { t } = useI18n()
const scene = useCanvasScene()
const { workspace, shell, view, camera, layout, paging, focus } = scene
const nodes = scene.nodes.all
const { announcement } = scene.graph
const navigation = camera.navigation
// The canvas announces moves itself, in the user's language and by the card's name.
const spoken = { 'node.a11yDescription.ariaLiveMessage': () => '' }
const hideAttribution = import.meta.env.VITE_CANVAS_VUE_FLOW_ATTRIBUTION === 'false'
const arrangement = useAutomationEdit('canvas', () => scene.route.canvasId.value)

const { image: background, url: backgroundUrl } = scene.background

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
        onClick: scene.windows.choose,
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
    :ref="(element) => (scene.surface.value = element as HTMLElement)"
    :inert="!!shell.featurePage || shell.menu === 'create' || layout.busy.value || undefined"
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
    @wheel.capture="navigation.wheel"
    @pointermove="navigation.panMove"
    @lostpointercapture.self="navigation.endPan"
    @touchstart.capture="navigation.touchStart"
    @touchmove.capture="navigation.touchMove"
    @touchend.capture="navigation.touchEnd"
    @touchcancel.capture="navigation.touchCancel"
    @click.capture="navigation.click"
  >
    <AutomationBanner v-if="arrangement?.active" :edit="arrangement" />
    <CanvasFileDrop v-if="!layout.editing.value" />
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
    <span class="sr-only" role="status">{{ announcement }}</span>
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
        :nodes="nodes"
        :style="{ '--card-resize-hit': `${8 / Math.min(camera.view().zoom, 1)}px` }"
        :min-zoom="camera.zoomLimits.value.min"
        :max-zoom="camera.zoomLimits.value.max"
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
        :auto-pan-on-node-focus="false"
        :aria-label-config="spoken"
        :pro-options="{ hideAttribution }"
        @vue:mounted="camera.mounted"
        @pane-click="layout.selected.value = ''"
        @node-drag-start="({ node }) => layout.dragStart(node.id)"
        @node-drag="({ event }) => layout.drag(event)"
        @node-drag-stop="layout.dragStop"
        @move-end="({ event }) => event && camera.landed()"
        @nodes-change="layout.change"
      >
        <template #node-terminal="{ id, data }"><TerminalNode :id="id" :data="data" /></template>
        <template #node-note="{ id, data }"><NoteNode :id="id" :data="data" /></template>
        <template #node-asset="{ id, data }">
          <!-- Re-read the file chosen in the other window when the card returns. -->
          <AssetNode :id="id" :key="scene.pip.holds(id) ? 'away' : id" :data="data" />
        </template>
        <template #node-overview-group="{ data }"><GroupNode :data="data" /></template>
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
      v-if="shell.fullscreen && !shell.sidebarDrawer && !view.navigation && !focus.terminal.value"
      class="absolute left-[max(0.75rem,var(--ui-safe-left))] top-[max(0.75rem,var(--ui-safe-top))] z-[5]"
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
.graph-wrap {
  position: relative;
  flex: 1;
  width: 100%;
  overflow: clip;
  zoom: calc(1 / var(--ui-zoom));
  background: var(--ui-bg-muted) radial-gradient(var(--scene-dot) 1px, transparent 1px);
  background-size: 24px 24px;
}
.graph-wrap.has-background {
  background-image: none;
}
.mobile-layout .graph-wrap {
  touch-action: none;
}
/* Vue Flow measures in screen pixels, so its stage cancels the page's zoom and the camera applies the
   interface scale to the graph (useCanvasCamera). What lies over the graph is ordinary interface. */
.graph-wrap > :not(.canvas-layout-layer, .canvas-background),
.canvas-layout-layer > :not(.vue-flow) {
  zoom: var(--ui-zoom);
}
.canvas-background {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: var(--wallpaper-opacity);
  pointer-events: none;
  user-select: none;
}
@media (prefers-reduced-motion: no-preference) {
  .canvas-background {
    transition: opacity var(--canvas-motion);
    @starting-style {
      opacity: 0;
    }
  }
}
.vue-flow {
  overflow: clip;
  /* The library has a background and a colour scheme of its own. */
  background: none;
  color-scheme: inherit;
}
/* A frame would keep the moves and the release of a drag that began on the canvas. */
.graph-wrap:active :deep(iframe) {
  pointer-events: none;
}
/* The outer frame takes focus from Tab and from a device handoff; a press focuses the content. */
.graph-wrap :deep(.vue-flow__node.selectable:focus-visible) {
  outline: 2px solid var(--ui-primary);
  outline-offset: 2px;
  border-radius: calc(var(--ui-radius) * 2);
}
.pan-ready :deep(.vue-flow *) {
  cursor: grab !important;
}
.panning,
.panning :deep(.vue-flow *),
.panning :deep(.vue-flow__pane::before) {
  cursor: grabbing !important;
}
.layout-edit-bar {
  position: absolute;
  inset: auto 0.75rem 0.75rem;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-elevated);
}
</style>
