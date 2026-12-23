<script setup lang="ts">
import { computed } from 'vue'
import type { ProgramStatus } from '../../../shared/status'
import { statusColor, statusLabel } from '../utils/status'

// A program's state as one dot, wherever a list or a window names it: the colour is the state's,
// the name is its own for a reader who cannot see it.
const props = defineProps<{
  status: ProgramStatus
  /** The dot marks a state the window now has, so it may pulse. */
  pulse?: boolean
  /** What the dot says, when the state's name is not enough. */
  title?: string
  /** A dot that repeats words already beside it asks nothing of a reader. */
  decorative?: boolean
}>()
const style = computed(() => ({ '--program-color': statusColor(props.status) }))
const label = computed(() => props.title ?? statusLabel(props.status))
</script>

<template>
  <i
    class="program-dot"
    :style="style"
    :data-status-pulse="pulse || undefined"
    :role="decorative ? undefined : 'img'"
    :aria-label="decorative ? undefined : label"
    :aria-hidden="decorative ? 'true' : undefined"
    :title="decorative ? undefined : label"
  />
</template>

<style scoped>
.program-dot {
  display: inline-block;
  flex: none;
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 50%;
  background: var(--program-color);
}
@media (prefers-reduced-motion: no-preference) {
  .program-dot {
    transition: background-color var(--duration) ease-out;
  }
}
</style>
