<script setup lang="ts">
// A short notice over a card's content. It never stands between the pointer and the content:
// only the buttons in it take presses.
defineProps<{
  tone?: 'warning' | 'error'
  /** Centred over the top edge, for a state every viewer must see; otherwise at the top end. */
  centered?: boolean
}>()
</script>

<template>
  <div class="terminal-notice" :class="[tone, { centered }]"><slot /></div>
</template>

<style scoped>
.terminal-notice {
  position: absolute;
  z-index: 8;
  top: 0.5rem;
  right: 0.5rem;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--ui-border-accented);
  border-radius: var(--ui-radius);
  background: var(--ui-bg-elevated);
  color: var(--ui-text-toned);
  font-size: var(--text-xs);
  pointer-events: none;
}
.terminal-notice :deep(button) {
  pointer-events: auto;
}
.centered,
.terminal-notice:has(button) {
  padding-right: 0.25rem;
}
.centered {
  right: auto;
  left: 50%;
  max-width: calc(100% - 1.25rem);
  transform: translateX(-50%);
  white-space: nowrap;
}
.warning {
  border-color: color-mix(in oklab, var(--ui-warning) 30%, transparent);
  background: color-mix(in oklab, var(--ui-warning) 12%, var(--ui-bg-elevated));
  color: var(--ui-warning);
}
.error {
  border-color: color-mix(in oklab, var(--ui-error) 25%, transparent);
  background: color-mix(in oklab, var(--ui-error) 10%, var(--ui-bg-elevated));
  color: var(--ui-error);
}
</style>
