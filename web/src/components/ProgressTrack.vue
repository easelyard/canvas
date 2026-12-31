<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    /** 0 to 1, or null while the total is unknown. */
    value: number | null
    label: string
    size?: 'sm' | 'md'
    /** Stops the sheen or sweep without changing what the bar shows. */
    paused?: boolean
  }>(),
  { size: 'md', paused: false },
)

const ratio = computed(() => (props.value === null ? null : Math.min(1, Math.max(0, props.value))))
const percent = computed(() => (ratio.value === null ? undefined : Math.round(ratio.value * 100)))
</script>

<template>
  <div
    class="progress-track"
    :class="[`progress-track-${size}`, { 'is-paused': paused }]"
    role="progressbar"
    :aria-label="label"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-valuenow="percent"
  >
    <div
      v-if="ratio !== null"
      class="progress-fill"
      :style="{ transform: `scaleX(${ratio.toFixed(5)})` }"
    >
      <div v-if="!paused" class="progress-sheen" />
    </div>
    <div v-else class="progress-sweep" />
  </div>
</template>

<style scoped>
.progress-track {
  position: relative;
  width: 100%;
  border-radius: 9999px;
  background: var(--ui-bg-accented);
  overflow: hidden;
}
.progress-track-sm {
  height: 0.125rem;
}
.progress-track-md {
  height: 0.25rem;
}
.progress-fill {
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  background: var(--ui-primary);
  transform-origin: left center;
  transition: transform 180ms ease-out;
  overflow: hidden;
}
.progress-sheen {
  position: absolute;
  inset: 0;
  width: 45%;
  background: linear-gradient(90deg, transparent 0%, rgb(255 246 238 / 0.48) 50%, transparent 100%);
  animation: progress-sheen 1.35s ease-in-out infinite;
}
.progress-sweep {
  position: absolute;
  inset: 0;
  width: 35%;
  border-radius: inherit;
  background: var(--ui-primary);
  opacity: 0.55;
  animation: progress-sweep 1.35s ease-in-out infinite;
}
.is-paused .progress-sheen,
.is-paused .progress-sweep {
  animation-play-state: paused;
}
@keyframes progress-sheen {
  from {
    transform: translateX(-120%);
  }
  to {
    transform: translateX(320%);
  }
}
@keyframes progress-sweep {
  from {
    transform: translateX(-110%);
  }
  to {
    transform: translateX(310%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .progress-fill {
    transition: none;
  }
  .progress-sheen {
    display: none;
  }
  .progress-sweep {
    width: 100%;
    opacity: 0.35;
    animation: none;
    transform: none;
  }
}
</style>
