<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { progressShare, type CardProgress } from '../../utils/canvas/progress-fill'
import { cutoutPosition, cutoutWidth } from '../../composables/display-cutout'

// The header of every card and of the preview dialog: a status, a title, and actions. On a touch
// layout (split) it is two halves of one width, every control a 44px target: the status, the title
// and anything beside it in the leading half, the actions in the trailing one. A header on the
// screen's top edge (edge: a maximized card, a fullscreen preview) pads the status bar; in
// fullscreen, where the status bar is gone, it leaves the camera a column of its own, at the side
// or between the halves as the display settings say, and the halves share what remains. The
// settings preview of that (preview) always shows the column.
//
// One layout for every case: five columns, three of them the camera's, at most one of those wider
// than nothing.
const { t } = useI18n()
const props = defineProps<{
  split?: boolean
  edge?: boolean
  preview?: boolean
  progress?: CardProgress
}>()
const cutout = computed(() =>
  (props.edge || props.preview) && cutoutWidth.value > 0 ? cutoutPosition.value : undefined,
)
// Each half keeps room for two controls whatever width the camera is given.
const style = computed(() =>
  cutout.value
    ? {
        [`--cutout-${cutout.value}`]: `min(calc(${cutoutWidth.value}px / var(--ui-zoom)), max(0px, calc(100% - 11rem)))`,
      }
    : undefined,
)
</script>

<template>
  <header
    class="card-header"
    :class="{ split, edge, preview }"
    :data-cutout-position="cutout"
    :style="style"
  >
    <div
      v-if="progress"
      class="card-progress"
      role="progressbar"
      :aria-label="t('common.progress')"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuenow="progress.value ?? undefined"
      :data-state="progress.state"
      :style="{ '--progress-share': progressShare(progress) }"
    >
      <span class="card-progress-fill" />
    </div>
    <div class="card-header-lead"><slot /></div>
    <div class="card-header-tail"><slot name="actions" /></div>
  </header>
</template>

<style>
/* Unscoped: the rules follow the page's fullscreen and camera state, and these class names are
   this component's alone. A card's own header row: the halves are not boxes of their own. */
.card-header-lead,
.card-header-tail {
  display: contents;
}
header.card-header.split {
  --edge-top: 0px;
  display: grid;
  grid-template-columns:
    var(--camera-left, 0px) minmax(0, 1fr) var(--camera-center, 0px) minmax(0, 1fr)
    var(--camera-right, 0px);
  align-items: stretch;
  height: calc(2.75rem + var(--edge-top));
  min-height: calc(2.75rem + var(--edge-top));
  flex: 0 0 calc(2.75rem + var(--edge-top));
  padding: var(--edge-top) 0 0;
  gap: 0;
  border-radius: 0;
  cursor: default;
}
header.card-header.split > .card-header-lead {
  display: flex;
  grid-column: 2;
  align-items: center;
  min-width: 0;
  overflow: hidden;
}
header.card-header.split > .card-header-tail {
  display: flex;
  grid-column: 4;
  align-items: center;
  justify-content: flex-end;
  min-width: 0;
  overflow: hidden;
}
/* Outside fullscreen the status bar is above the screen's top edge. */
header.card-header.split.edge {
  --edge-top: var(--mobile-safe-top, var(--ui-safe-top, 0px));
}
.canvas-fullscreen header.card-header.split.edge {
  --edge-top: 0px;
}
/* In fullscreen the camera is in the top edge itself. */
.canvas-fullscreen.has-display-cutout header.card-header.split.edge,
header.card-header.split.preview {
  --camera-left: var(--cutout-left, 0px);
  --camera-center: var(--cutout-center, 0px);
  --camera-right: var(--cutout-right, 0px);
}
</style>
