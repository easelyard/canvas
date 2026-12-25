<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useVueFlow } from '@vue-flow/core'
import { NodeResizeControl } from '@vue-flow/node-resizer'
import { useI18n } from 'vue-i18n'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { minimumCardSize } from '../../composables/canvas/scene/layout'
import { uiZoom } from '../../composables/ui-scale'
import { useMicaCover } from '../../composables/canvas/mica'

const { id, width, height, kind } = defineProps<{
  id: string
  kind: 'terminal' | 'note' | 'asset' | 'app'
  label: string
  width: number
  height: number
  unresizable?: boolean
}>()
const { editing, busy, selected: selectedId, resizeStart, resizeEnd } = useCanvasScene().layout
const { viewport } = useVueFlow()
const { t } = useI18n()
const zoom = computed(() => viewport.value.zoom / uiZoom.value)
const mask = useTemplateRef<HTMLElement>('mask')
useMicaCover(mask, () => true)
const selected = computed(() => selectedId.value === id)
const handles = computed(() =>
  width * zoom.value >= 132 && height * zoom.value >= 132
    ? (['right', 'bottom', 'bottom-right'] as const)
    : (['bottom-right'] as const),
)
const minimum = computed(() => minimumCardSize(kind === 'app' ? 'terminal' : kind))
const icons = {
  terminal: 'i-lucide-square-terminal',
  note: 'i-lucide-sticky-note',
  asset: 'i-lucide-package',
  app: 'i-lucide-globe',
}
</script>

<template>
  <template v-if="editing">
    <div
      ref="mask"
      class="card-layout-mask mica outline-primary/25 -outline-offset-3 focus-visible:outline-3"
      :class="{ 'layout-selected': selected }"
      :style="{ '--layout-pixel': `${1 / zoom}px` }"
      role="button"
      tabindex="0"
      :aria-label="t('app.layoutSelect')"
      :aria-pressed="selected"
      @click.stop="selectedId = id"
      @keydown.enter.stop.prevent="selectedId = id"
      @keydown.space.stop.prevent="selectedId = id"
    >
      <span class="layout-title" :title="label">{{ label }}</span>
      <UIcon :name="icons[kind]" class="layout-kind" />
    </div>
    <template v-if="selected && !busy && !unresizable">
      <NodeResizeControl
        v-for="position in handles"
        :key="position"
        :node-id="id"
        :position="position"
        :auto-scale="false"
        :min-width="minimum.width"
        :min-height="minimum.height"
        :max-width="4000"
        :max-height="3000"
        class="layout-resize-control"
        :style="{
          width: `${44 / zoom}px`,
          height: `${44 / zoom}px`,
          '--layout-icon-size': `${18 / zoom}px`,
        }"
        :aria-label="
          t(
            position === 'right'
              ? 'app.layoutWidth'
              : position === 'bottom'
                ? 'app.layoutHeight'
                : 'app.layoutSize',
          )
        "
        @resize-start="({ params }) => resizeStart(id, params)"
        @resize-end="resizeEnd"
      >
        <span class="layout-resize-glyph">
          <UIcon
            :name="
              position === 'right'
                ? 'i-lucide-move-horizontal'
                : position === 'bottom'
                  ? 'i-lucide-move-vertical'
                  : 'i-lucide-move-diagonal-2'
            "
          />
        </span>
      </NodeResizeControl>
    </template>
  </template>
</template>

<style scoped>
.card-layout-mask {
  position: absolute;
  inset: 0;
  z-index: 30;
  display: grid;
  place-items: center;
  border-radius: calc(var(--ui-radius) * 2);
  touch-action: none;
  color: var(--ui-text-muted);
  cursor: grab;
  pointer-events: auto;
}
.card-layout-mask.layout-selected {
  box-shadow: inset 0 0 0 calc(2 * var(--layout-pixel)) var(--ui-primary);
}
.layout-title {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: var(--card-header-height);
  line-height: var(--card-header-height);
  display: block;
  padding: 0 0.75rem;
  background: var(--ui-bg-elevated);
  color: var(--ui-text);
  font-size: var(--text-sm);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  border-bottom: 1px solid var(--ui-border-accented);
  pointer-events: none;
}
.layout-kind {
  width: calc(32 * var(--layout-pixel));
  height: calc(32 * var(--layout-pixel));
  opacity: 0.6;
  pointer-events: none;
}
.vue-flow__resize-control.layout-resize-control {
  z-index: 32;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 1;
  border: 0;
  background: transparent;
  pointer-events: auto;
  touch-action: none;
}
.layout-resize-glyph {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--layout-icon-size);
  height: var(--layout-icon-size);
  padding: calc(var(--layout-icon-size) / 3);
  box-sizing: content-box;
  background: var(--ui-primary);
  color: var(--ui-text-inverted);
  border-radius: 50%;
  pointer-events: none;
}
.layout-resize-glyph > span,
.layout-resize-glyph > svg {
  width: 100%;
  height: 100%;
}
</style>
