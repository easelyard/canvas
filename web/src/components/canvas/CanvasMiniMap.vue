<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useElementSize } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { MiniMap } from '@vue-flow/minimap'
import type { GraphNode } from '@vue-flow/core'
import UButton from '@nuxt/ui/components/Button.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { isCard } from '../../composables/canvas/scene/graph'
import { usePointerDismiss } from '../../composables/pointer-dismiss'
import { useDnd } from '../../composables/workspace/dnd'
import { assetLabel } from '../../composables/files/assets'
import { noteColor, statusColor } from '../../utils/status'
import { needsAttention } from '../../utils/workspace/canvas-status'
import WindowTitle from '../workspace/WindowTitle.vue'
import MinimapProgress from './MinimapProgress.vue'

const { t } = useI18n()
const scene = useCanvasScene()
const { shell, camera, paging, flow } = scene
const dnd = useDnd()
const expanded = scene.menus.minimap
const compact = computed(() => shell.sidebarDrawer && !shell.mobile)
const root = useTemplateRef('root')
const surface = useTemplateRef('surface')
const { width, height } = useElementSize(surface)
usePointerDismiss(expanded, root)
onBeforeUnmount(() => (expanded.value = false))

// Keep VueFlow's global bounds and viewport. Paint the cards once, in canvas stacking order.
const nodes = computed(() => flow.getNodesInitialized.value.filter((node) => !node.hidden))
const types = computed(() => [...new Set(nodes.value.map((node) => node.type))])
const ordered = computed(() =>
  nodes.value.filter(isCard).sort((a, b) => a.computedPosition.z - b.computedPosition.z),
)
function status(node: GraphNode) {
  return dnd.windowMuted(node.data.terminalId) ? 'unknown' : node.data.status
}
function color(node: GraphNode) {
  if (node.type === 'terminal') return statusColor(status(node))
  if (node.type === 'note') return noteColor(node.data.color)
  return 'var(--asset-color)'
}

const peer = scene.presence.previewed
const deviceFrame = computed(() => {
  const view = peer.value?.view
  if (!view) return
  if (peer.value?.destination.region) return peer.value.destination.region
  const node = ordered.value.find((n) => n.id === view.card?.id)
  return node && { ...node.computedPosition, ...node.dimensions }
})
const previewId = ref('')
const preview = computed(() => flow.findNode(previewId.value))
watch(expanded, () => (previewId.value = ''))
function choose(node?: GraphNode) {
  if (!node) return
  void camera.show(node)
  expanded.value = false
}

// The surface handles touch itself. Suppress the synthetic click after the map changes size.
// During a slide, hit-test the painted tile under the finger, including overlapping cards.
function point(event: PointerEvent) {
  if (!expanded.value || !event.isPrimary) return
  const tile = document.elementFromPoint(event.clientX, event.clientY)?.closest('.minimap-card')
  previewId.value = tile?.id ?? ''
}
function press(event: PointerEvent) {
  if (event.pointerType === 'mouse' || !event.isPrimary) return
  surface.value?.setPointerCapture(event.pointerId)
  point(event)
}
function release(event: PointerEvent) {
  if (!surface.value?.hasPointerCapture(event.pointerId)) return
  if (!expanded.value) {
    expanded.value = true
    return
  }
  point(event)
  choose(preview.value)
}
</script>

<template>
  <div ref="root" class="minimap-anchor" :class="{ compact, expanded, peek: compact && peer }">
    <div class="minimap-panel">
      <div v-if="expanded" class="minimap-heading">
        <template v-if="peer && shell.mobile && !preview">
          <span class="size-2 shrink-0 rounded-full" :style="{ background: peer.color }" />
          <span class="flex-1 truncate">{{ peer.label }}</span>
          <UButton
            variant="ghost"
            size="sm"
            :label="t('devices.go')"
            @click="scene.presence.selectPeer(peer.id, true)"
          />
        </template>
        <template v-else-if="preview">
          <span class="size-2 shrink-0 rounded-full" :style="{ background: color(preview) }" />
          <WindowTitle v-if="preview.type === 'terminal'" class="flex-1" :window="preview.data" />
          <span v-else class="truncate">
            {{
              preview.type === 'note'
                ? preview.data.title || t('app.note')
                : assetLabel(preview.data.asset)
            }}
          </span>
        </template>
        <span v-else class="truncate">{{ scene.name.value }}</span>
      </div>
      <div
        v-if="!compact || expanded || peer"
        ref="surface"
        class="minimap-surface"
        @touchstart.capture.prevent
        @pointerdown="press"
        @pointermove="point"
        @pointerup="release"
        @pointerleave="previewId = ''"
        @pointercancel="previewId = ''"
      >
        <MiniMap
          v-if="width && height"
          :aria-label="t('app.windowNavigation')"
          :width="width"
          :height="height"
          :pannable="!paging.active.value"
          :zoomable="!shell.mobile && !paging.active.value"
        >
          <template v-for="type in types" :key="type" #[`node-${type}`]="slot">
            <g v-if="slot.id === nodes[0]?.id">
              <g v-for="node in ordered" :key="node.id">
                <!-- Keep covered cards opaque even while their covering card pulses. -->
                <rect
                  class="minimap-card-backing"
                  :x="node.computedPosition.x"
                  :y="node.computedPosition.y"
                  v-bind="node.dimensions"
                  pointer-events="none"
                />
                <rect
                  :id="node.id"
                  class="vue-flow__minimap-node minimap-card"
                  :class="{
                    dragging: node.dragging,
                    selected: node.selected,
                    'minimap-window': node.type === 'terminal',
                    'minimap-pulse':
                      node.type === 'terminal' &&
                      node.data.statusFresh &&
                      needsAttention(status(node)),
                    'minimap-current':
                      paging.active.value &&
                      node.type === 'terminal' &&
                      paging.current.value?.id === node.id,
                    'minimap-preview': previewId === node.id || peer?.view.card?.id === node.id,
                  }"
                  :x="node.computedPosition.x"
                  :y="node.computedPosition.y"
                  v-bind="node.dimensions"
                  fill="currentColor"
                  :style="{ color: color(node) }"
                  @click.stop="choose(node)"
                />
                <MinimapProgress
                  v-if="node.data.progress"
                  :progress="node.data.progress"
                  :x="node.computedPosition.x"
                  :y="node.computedPosition.y"
                  v-bind="node.dimensions"
                />
              </g>
              <rect
                v-if="deviceFrame"
                v-bind="deviceFrame"
                :stroke="peer?.color"
                class="device-frame"
                fill="none"
                vector-effect="non-scaling-stroke"
                stroke-width="2"
                pointer-events="none"
              />
            </g>
          </template>
        </MiniMap>
      </div>
      <UButton
        class="minimap-expand"
        color="neutral"
        variant="ghost"
        square
        :size="expanded || compact ? 'sm' : 'xs'"
        :icon="expanded ? 'i-lucide-x' : compact ? 'i-lucide-map' : 'i-lucide-maximize-2'"
        :title="expanded ? t('common.close') : t('app.expandMinimap')"
        :aria-label="expanded ? t('common.close') : t('app.expandMinimap')"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
        @keydown.tab="expanded = false"
      />
    </div>
  </div>
</template>

<style scoped>
.minimap-anchor {
  position: relative;
  flex: none;
}
.sidebar .minimap-anchor {
  height: 105px;
  border-top: 1px solid var(--scene-line);
}
.sidebar .minimap-anchor:not(.expanded) .minimap-panel {
  background: transparent;
  border: none;
  border-radius: 0;
}
.minimap-panel {
  position: absolute;
  inset: 0;
  background-color: var(--surface);
  border: 1px solid var(--ui-border-accented);
  border-radius: calc(var(--ui-radius) * 2);
  overflow: hidden;
  user-select: none;
}
.minimap-surface {
  width: 100%;
  height: 100%;
  touch-action: none;
}
.minimap-surface :deep(.vue-flow__minimap) {
  margin: 0;
  position: static;
  background: transparent;
}
.minimap-surface :deep(svg) {
  display: block;
}
.minimap-expand {
  position: absolute;
  top: 2px;
  right: 2px;
  background: color-mix(in oklab, var(--surface) 85%, transparent);
}
.mobile-layout .minimap-anchor {
  position: absolute;
  top: 8px;
  right: max(8px, env(safe-area-inset-right));
  width: 98px;
  height: 66px;
  z-index: 5;
  zoom: calc(1 / var(--ui-zoom));
}
.canvas-fullscreen.mobile-layout .minimap-anchor {
  top: max(8px, env(safe-area-inset-top));
}
.mobile-layout .minimap-panel {
  box-shadow: var(--float-shadow);
}
.compact {
  width: 28px;
  height: 28px;
}
.compact:not(.expanded):not(.peek) .minimap-panel {
  background: transparent;
  position: static;
  border: none;
}
.compact.peek:not(.expanded) .minimap-panel {
  inset: auto 0 32px auto;
  width: 160px;
  height: 105px;
  pointer-events: none;
}
.compact:not(.expanded) .minimap-expand {
  inset: 0;
}
.mobile-layout .expanded .minimap-panel {
  inset: 0 0 auto auto;
}
.expanded .minimap-panel {
  inset: auto auto 0 0;
  z-index: 6;
  box-shadow: var(--float-shadow);
}
.expanded .minimap-surface {
  width: min(590px, calc(var(--ui-viewport-width) - 24px));
  height: auto;
  aspect-ratio: 1.5;
  max-height: max(98px, calc(var(--ui-viewport-height) - var(--app-header-height) - 164px));
}
.compact.expanded .minimap-panel {
  position: fixed;
  inset: auto auto 42px 50%;
  transform: translateX(-50%);
}
.compact.expanded .minimap-surface {
  max-height: calc(var(--ui-viewport-height) - var(--app-header-height) - 90px);
}
.mobile-layout .expanded .minimap-surface {
  width: min(590px, calc(100dvw - 22px - env(safe-area-inset-left) - env(safe-area-inset-right)));
  max-height: calc(100dvh - 130px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
}
.minimap-heading {
  contain: inline-size;
  height: 36px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 42px 0 12px;
  font-size: var(--text-sm);
}
.mobile-layout .minimap-heading {
  height: 44px;
}
.expanded .minimap-expand {
  top: 5px;
  right: 5px;
  width: 26px;
  height: 26px;
}
.mobile-layout .expanded .minimap-expand {
  width: 34px;
  height: 34px;
}
</style>
