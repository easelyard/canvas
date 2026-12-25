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
const { edge, preview } = defineProps<{
  split?: boolean
  edge?: boolean
  preview?: boolean
  progress?: CardProgress
}>()
const cutout = computed(() =>
  (edge || preview) && cutoutWidth.value > 0 ? cutoutPosition.value : undefined,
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
   this component's alone. */
.card-header {
  position: relative;
  display: flex;
  flex: none;
  align-items: center;
  /* The progress fill paints between the header's colour and its content. */
  isolation: isolate;
}
/* Checklist or terminal (OSC 9;4) progress tints the header. While a program runs, a sweep
   moves through the filled part only, rightwards, or leftwards without a percentage; paused
   breathes; stopped holds still with a mark at its edge. Without motion, only the fill shows. */
.card-progress {
  position: absolute;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  pointer-events: none;
}
.card-progress-fill {
  position: absolute;
  inset: 0 auto 0 0;
  width: calc(var(--progress-share) * 100%);
  background: var(--progress-fill);
}
.card-progress[data-state='error'] .card-progress-fill {
  /* A mark at the fill's edge: a 1px strip, not an offset inset shadow, whose cut-out edges leave
     a faint line along the fill's top and bottom when they fall between device pixels. */
  background:
    linear-gradient(var(--progress-edge), var(--progress-edge)) right / 1px 100% no-repeat,
    var(--progress-fill);
}
@media (prefers-reduced-motion: no-preference) {
  .card-progress-fill {
    transition: width var(--duration) ease-out;
  }
  .card-progress:is([data-state='normal'], [data-state='indeterminate'])
    .card-progress-fill::after {
    content: '';
    position: absolute;
    inset: 0;
    /* The band is SWEEP_BAND of the fill (utils/canvas/progress-fill.ts), as on the minimap. */
    background: linear-gradient(90deg, transparent, var(--progress-sweep), transparent) no-repeat;
    background-size: 30% 100%;
    animation: progress-sweep 1.8s linear infinite;
  }
  .card-progress[data-state='indeterminate'] .card-progress-fill::after {
    animation-direction: reverse;
  }
  .card-progress[data-state='paused'] .card-progress-fill {
    animation: progress-breath 3.6s ease-in-out infinite;
  }
}
@keyframes progress-sweep {
  from {
    background-position: -50% 0;
  }
  to {
    background-position: 150% 0;
  }
}
/* A card's own header row: the halves are not boxes of their own. */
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
  padding: var(--edge-top) 0 0;
  gap: 0;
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
