<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useTemplateRef, watch, watchPostEffect } from 'vue'
import { useElementSize, useMutationObserver } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { MiniMap } from '@vue-flow/minimap'
import type { GraphNode } from '@vue-flow/core'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { isCard } from '../../composables/canvas/scene/graph'
import { windowAutomation } from '../../composables/terminal/window-automation'
import { useTimeFormat } from '../../composables/time-format'
import { usePointerDismiss } from '../../composables/pointer-dismiss'
import { useDnd } from '../../composables/workspace/dnd'
import { minimapEdge } from '../../utils/canvas/minimap-edge'
import { noteColor, statusColor } from '../../utils/status'
import { preferredPane } from '../../utils/workspace/canvas-agents'
import { needsAttention } from '../../utils/workspace/canvas-status'
import WindowTitle from '../workspace/WindowTitle.vue'
import MinimapProgress from './MinimapProgress.vue'

const { t } = useI18n()
const time = useTimeFormat()
const scene = useCanvasScene()
const { shell, camera, paging, flow } = scene
const dnd = useDnd()
const expanded = scene.minimapOpen
const compact = computed(() => shell.sidebarDrawer && !shell.mobile)
const root = useTemplateRef('root')
const surface = useTemplateRef('surface')
const { width, height } = useElementSize(surface)
usePointerDismiss(expanded, root, {
  // Device buttons toggle or replace the open preview themselves.
  outside: (event) =>
    !shell.mobile || !(event.target instanceof Element && event.target.closest('[data-peer]')),
})
onBeforeUnmount(() => (expanded.value = false))

// Keep VueFlow's global bounds and viewport. Paint the cards once, in canvas stacking order.
const nodes = computed(() => flow.getNodesInitialized.value.filter((node) => !node.hidden))
const types = computed(() => [...new Set(nodes.value.map((node) => node.type))])
function control(node: GraphNode): keyof typeof icons | undefined {
  const automation =
    node.type === 'terminal' && !node.data.closed && node.data.available
      ? windowAutomation(node.id)
      : undefined
  if (automation?.takeover) return 'hand'
  if (scene.pip.current.value?.node.id === node.id || scene.graph.elsewhere.has(node.id))
    return 'external-link'
  if (automation?.exclusive) return 'lock'
}
const icons = {
  hand: 'i-lucide-hand',
  lock: 'i-lucide-lock',
  'external-link': 'i-lucide-external-link',
}
const ordered = computed(() =>
  nodes.value
    .filter(isCard)
    .sort((a, b) => a.computedPosition.z - b.computedPosition.z)
    .map((node) => ({ node, mark: control(node) })),
)
function status(node: GraphNode) {
  return dnd.windowMuted(node.data.terminalId) ? 'unknown' : node.data.status
}
function color(node: GraphNode) {
  if (node.type === 'terminal') return statusColor(status(node))
  if (node.type === 'note') return noteColor(node.data.color)
  return 'var(--asset-color)'
}

const peer = scene.peers.previewed
const previewId = ref('')
const selected = computed(() => (previewId.value ? undefined : peer.value))
const preview = computed(() => {
  const id = previewId.value || selected.value?.destination.frameId
  return id ? flow.findNode(id) : undefined
})

// Vue Flow owns the map scale. Measure only when a marker or a region needs it.
const region = computed(() => selected.value?.destination.region)
const map = useTemplateRef<{ $el: HTMLElement }>('map')
const svg = computed(() =>
  region.value || ordered.value.some(({ mark }) => mark)
    ? map.value?.$el.querySelector('svg')
    : undefined,
)
const unit = ref(0)
const edge = ref('')
function measure() {
  const box = svg.value?.viewBox.baseVal
  unit.value =
    box && width.value && height.value
      ? Math.max(box.width / width.value, box.height / height.value)
      : 0
  edge.value =
    box && region.value
      ? minimapEdge(box, { width: width.value, height: height.value }, region.value)
      : ''
}
watchPostEffect(measure)
useMutationObserver(svg, measure, { attributeFilter: ['viewBox'] })

watch(expanded, () => (previewId.value = ''))
function choose(node?: GraphNode) {
  if (!node) return
  const terminal =
    node.type === 'terminal' &&
    node.data.available &&
    !node.data.closed &&
    !scene.layout.editing.value
  const paneId = terminal ? preferredPane(node.data.panes)?.id : undefined
  // The card the user already reads stays focused: closing the map returns to it as it was.
  if (
    terminal &&
    scene.focus.selected.value?.terminalId === node.id &&
    scene.reveal.cardInView(node.id)
  ) {
    expanded.value = false
    scene.focus.requestFocus({ kind: 'terminal', id: node.id }, 'canvas', { paneId })
    return
  }
  // Closing a preview must not briefly resume reading the previous terminal.
  if (expanded.value) scene.focus.clearContent()
  if (terminal) void scene.reveal.goTo(scene.route.canvasId.value, { terminalId: node.id, paneId })
  else void camera.show(node)
  expanded.value = false
}

// The surface handles touch itself. Suppress the synthetic click after the map changes size.
// During a slide, hit-test the painted tile under the finger, including overlapping cards.
function point(event: PointerEvent) {
  if (event.pointerType === 'mouse' && event.buttons === 1 && !paging.active.value)
    camera.manipulate()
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
  if (previewId.value) choose(preview.value)
}
</script>

<template>
  <div ref="root" class="minimap-anchor" :class="{ compact, expanded }">
    <div class="minimap-panel">
      <div class="minimap-heading">
        <template v-if="expanded">
          <div class="flex min-w-0 flex-1 items-center gap-2">
            <span
              v-if="selected || preview"
              class="size-2 shrink-0 rounded-full"
              :style="{ background: selected?.color ?? (preview && color(preview)) }"
            />
            <span v-if="selected" class="max-w-1/2 shrink-0 truncate">{{ selected.name }}</span>
            <WindowTitle
              v-if="preview?.type === 'terminal'"
              class="flex-1"
              :window="preview.data"
            />
            <span v-else-if="preview" class="truncate">
              {{
                preview.type === 'note'
                  ? preview.data.title || t('app.note')
                  : preview.data.asset.name
              }}
            </span>
            <span v-else-if="!selected" class="truncate">{{ scene.name.value }}</span>
          </div>
          <time v-if="selected?.away" class="shrink-0 text-xs text-muted tabular-nums">
            {{ time.compact(selected.view.activeAt) }}
          </time>
          <UButton
            v-if="selected && shell.mobile"
            variant="ghost"
            class="touch-target shrink-0"
            :label="t('devices.go')"
            @click="scene.peers.select(selected.id, true)"
          />
        </template>
        <UButton
          class="minimap-expand"
          color="neutral"
          variant="ghost"
          :class="{ 'touch-target': expanded && shell.mobile }"
          :size="expanded ? 'md' : compact ? 'sm' : 'xs'"
          :icon="expanded ? 'i-lucide-x' : compact ? 'i-lucide-map' : 'i-lucide-maximize-2'"
          :title="expanded ? t('common.close') : t('app.expandMinimap')"
          :aria-label="expanded ? t('common.close') : t('app.expandMinimap')"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
          @keydown.tab="expanded = false"
        />
      </div>
      <div
        v-if="!compact || expanded || peer"
        ref="surface"
        class="minimap-surface"
        @touchstart.capture.prevent
        @wheel.capture="!shell.mobile && !paging.active.value && camera.manipulate()"
        @pointerdown="press"
        @pointermove="point"
        @pointerup="release"
        @pointerleave="previewId = ''"
        @pointercancel="previewId = ''"
      >
        <MiniMap
          v-if="width && height"
          ref="map"
          :aria-label="t('app.windowNavigation')"
          :width="width"
          :height="height"
          :pannable="!paging.active.value"
          :zoomable="!shell.mobile && !paging.active.value"
        >
          <template v-for="type in types" :key="type" #[`node-${type}`]="slot">
            <g v-if="slot.id === nodes[0]?.id">
              <g v-for="{ node, mark } in ordered" :key="node.id">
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
                    'minimap-preview': previewId === node.id,
                  }"
                  :x="node.computedPosition.x"
                  :y="node.computedPosition.y"
                  v-bind="node.dimensions"
                  fill="currentColor"
                  :style="{ color: color(node) }"
                  @mousedown.prevent
                  @click.stop="choose(node)"
                />
                <MinimapProgress
                  v-if="node.data.progress"
                  :progress="node.data.progress"
                  :x="node.computedPosition.x"
                  :y="node.computedPosition.y"
                  v-bind="node.dimensions"
                />
                <foreignObject
                  v-if="
                    mark &&
                    unit &&
                    Math.min(node.dimensions.width, node.dimensions.height) >= 20 * unit
                  "
                  :data-control="mark"
                  :x="node.computedPosition.x + node.dimensions.width / 2 - 8 * unit"
                  :y="node.computedPosition.y + node.dimensions.height / 2 - 8 * unit"
                  :width="16 * unit"
                  :height="16 * unit"
                  pointer-events="none"
                >
                  <UIcon :name="icons[mark]" class="block size-full text-black/85" />
                </foreignObject>
              </g>
              <g v-if="selected" fill="none" stroke-width="2" pointer-events="none">
                <rect
                  v-if="region"
                  v-bind="region"
                  class="device-frame"
                  :stroke="selected.color"
                  vector-effect="non-scaling-stroke"
                />
                <rect
                  v-if="preview"
                  class="device-focus minimap-card"
                  :data-id="preview.id"
                  :x="preview.computedPosition.x"
                  :y="preview.computedPosition.y"
                  v-bind="preview.dimensions"
                  :stroke="selected.color"
                  vector-effect="non-scaling-stroke"
                />
              </g>
            </g>
          </template>
        </MiniMap>
        <span
          v-if="selected && edge"
          class="minimap-edge"
          :style="{ color: selected.color, maskImage: edge }"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.minimap-anchor {
  position: relative;
  flex: none;
}
.sidebar .minimap-anchor {
  height: 6.5rem;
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
}
.minimap-panel,
.compact:not(.expanded) .minimap-surface {
  background-color: var(--surface);
  border: 1px solid var(--ui-border-accented);
  border-radius: calc(var(--ui-radius) * 2);
  overflow: hidden;
  user-select: none;
}
.minimap-surface {
  position: relative;
  width: 100%;
  height: 100%;
  touch-action: none;
}
.minimap-edge {
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
  box-shadow:
    inset 0 0 0 2px,
    inset 0 0 12px;
}
.minimap-surface :deep(.vue-flow__minimap) {
  margin: 0;
  position: static;
  background: transparent;
}
.minimap-surface :deep(svg) {
  display: block;
}
.minimap-surface :deep(.vue-flow__minimap-mask) {
  pointer-events: none;
  fill: color-mix(in oklab, var(--ui-bg-muted) 36%, transparent);
  stroke: var(--ui-text);
  stroke-width: 1.35;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
  shape-rendering: geometricPrecision;
}
.minimap-surface :deep(:is(.minimap-card, .minimap-card-backing)) {
  shape-rendering: geometricPrecision;
  rx: 1.25%;
  ry: 1.85%;
}
.minimap-card-backing {
  fill: var(--surface);
}
.vue-flow__minimap-node {
  cursor: pointer;
  pointer-events: all;
  stroke: var(--surface);
  stroke-width: 0.7;
  vector-effect: non-scaling-stroke;
}
@media (prefers-reduced-motion: no-preference) {
  .vue-flow__minimap-node {
    transition:
      fill var(--duration) ease-out,
      stroke var(--duration) ease-out;
  }
}
/* Keep the terminal status hue. Small map tiles need a lighter fill than text on white. */
.minimap-window {
  fill: oklch(from currentColor 74% clamp(0.055, c, 0.115) h);
}
.minimap-preview,
.vue-flow__minimap-node:hover {
  filter: brightness(1.25);
}
.minimap-preview,
.minimap-current {
  stroke: var(--ui-text);
  stroke-width: 1.25;
}
.minimap-anchor:not(.expanded) .minimap-expand {
  position: absolute;
  z-index: 1;
  top: 0.25rem;
  right: 0.25rem;
  background: color-mix(in oklab, var(--surface) 85%, transparent);
}
.mobile-layout .minimap-anchor {
  position: absolute;
  top: 0.5rem;
  right: max(0.5rem, env(safe-area-inset-right));
  width: 6.25rem;
  height: 4.25rem;
  z-index: 5;
  zoom: calc(1 / var(--ui-zoom));
}
.canvas-fullscreen.mobile-layout .minimap-anchor {
  top: max(0.5rem, env(safe-area-inset-top));
}
.mobile-layout .minimap-panel {
  box-shadow: var(--float-shadow);
}
.compact {
  width: 1.75rem;
  height: 1.75rem;
}
.compact:not(.expanded) .minimap-panel {
  background: transparent;
  position: static;
  border: none;
}
.compact:not(.expanded) .minimap-surface {
  position: absolute;
  bottom: 2rem;
  left: calc(50% - 5rem);
  width: 10rem;
  height: 6.5rem;
  pointer-events: none;
}
.compact:not(.expanded) .minimap-expand {
  inset: 0;
  justify-content: center;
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
  width: min(37rem, calc(var(--ui-viewport-width) - 1.5rem));
  height: auto;
  aspect-ratio: 1.5;
  max-height: max(6.25rem, calc(var(--ui-viewport-height) - var(--app-header-height) - 10.25rem));
}
.compact.expanded .minimap-panel {
  position: fixed;
  inset: auto auto 2.75rem 50%;
  transform: translateX(-50%);
}
.compact.expanded .minimap-surface {
  max-height: calc(var(--ui-viewport-height) - var(--app-header-height) - 5.75rem);
}
.mobile-layout .expanded .minimap-surface {
  width: min(37rem, calc(100dvw - 1.5rem - env(safe-area-inset-left) - env(safe-area-inset-right)));
  max-height: calc(100dvh - 8.25rem - env(safe-area-inset-top) - env(safe-area-inset-bottom));
}
.expanded .minimap-heading {
  contain: inline-size;
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.25rem 0.25rem 0.25rem 0.75rem;
  font-size: var(--text-sm);
}
</style>
