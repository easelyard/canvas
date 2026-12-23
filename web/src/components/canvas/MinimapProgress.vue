<script setup lang="ts">
// A program's progress report (OSC 9;4) on its card's minimap block, as the card header shows it.
import { computed, useId } from 'vue'
import type { WindowProgress } from '../../../../shared/window-metadata'
import { SWEEP_BAND, progressLayers } from '../../utils/canvas/progress-fill'

const props = defineProps<{
  progress: WindowProgress
  x: number
  y: number
  width: number
  height: number
}>()
const id = useId()
const layers = computed(() => progressLayers(props.progress, { x: props.x, width: props.width }))
</script>

<template>
  <g
    class="minimap-progress"
    :data-state="progress.state"
    :clip-path="`url(#${id}-card)`"
    pointer-events="none"
  >
    <defs>
      <clipPath :id="`${id}-card`">
        <rect class="minimap-card" :x="x" :y="y" :width="width" :height="height" />
      </clipPath>
      <clipPath :id="`${id}-filled`">
        <rect :x="layers.filled.x" :y="y" :width="layers.filled.width" :height="height" />
      </clipPath>
      <linearGradient :id="`${id}-glint`">
        <stop offset="0" class="minimap-progress-glint" stop-opacity="0" />
        <stop offset="0.5" class="minimap-progress-glint" />
        <stop offset="1" class="minimap-progress-glint" stop-opacity="0" />
      </linearGradient>
    </defs>
    <rect
      v-if="layers.rest"
      class="minimap-progress-rest"
      :x="layers.rest.x"
      :y="y"
      :width="layers.rest.width"
      :height="height"
    />
    <rect
      v-if="layers.sweep"
      class="minimap-progress-sweep"
      :class="layers.sweep"
      :clip-path="`url(#${id}-filled)`"
      :x="layers.filled.x"
      :y="y"
      :width="layers.filled.width * SWEEP_BAND"
      :height="height"
      :fill="`url(#${id}-glint)`"
    />
    <line
      v-if="layers.edge !== undefined"
      class="minimap-progress-edge"
      :x1="layers.edge"
      :x2="layers.edge"
      :y1="y"
      :y2="y + height"
      vector-effect="non-scaling-stroke"
    />
  </g>
</template>

<style scoped>
.minimap-progress-rest {
  fill: var(--progress-rest);
}
.minimap-progress-glint {
  stop-color: var(--progress-glint);
}
.minimap-progress-edge {
  stroke: var(--progress-mark);
  stroke-width: 1.5;
}
.minimap-progress-sweep {
  display: none;
}
@media (prefers-reduced-motion: no-preference) {
  .minimap-progress-sweep {
    display: inline;
    transform-box: fill-box;
    animation: minimap-progress-sweep 1.8s linear infinite;
  }
  .minimap-progress-sweep.reverse {
    animation-direction: reverse;
  }
  .minimap-progress[data-state='paused'] .minimap-progress-rest {
    animation: progress-breath 3.6s ease-in-out infinite reverse;
  }
}
/* The band is SWEEP_BAND of the filled part, so it crosses it in one fixed travel. */
@keyframes minimap-progress-sweep {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(calc(100% / 0.3));
  }
}
</style>
