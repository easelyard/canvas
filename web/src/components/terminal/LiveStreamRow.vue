<script setup lang="ts">
// A stream as the picker at the Live dialog shows it: the dot that says whether it streams, the
// public id its server names it by, and its title — in the list a stream is chosen from, and in
// the field that says which one is chosen, so both read the same.
defineProps<{
  id: string
  label: string
  /** Whether someone streams to it now; a stream never streamed to has the same dot, unlit. */
  live: boolean
}>()
</script>

<template>
  <span class="live-stream">
    <span class="live-dot" :class="{ 'is-idle': !live }" aria-hidden="true" /><span
      class="live-stream-id"
      >{{ id }}</span
    ><span class="live-stream-title" :title="label">{{ label }}</span>
  </span>
</template>

<style scoped>
.live-stream {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
}
.live-stream-id {
  flex: 0 0 auto;
  color: var(--ui-text-muted);
  font-family: var(--font-mono, monospace);
  font-size: var(--text-xs);
}
.live-stream-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.live-dot {
  flex: 0 0 auto;
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 50%;
  background: var(--ui-success);
}
/* Nothing streams to it: the same dot, without its colour. */
.live-dot.is-idle {
  background: var(--ui-color-neutral-600);
}
</style>
