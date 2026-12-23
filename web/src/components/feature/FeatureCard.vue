<script setup lang="ts">
// One item of a Feature's page of cards (`.feature-cards`), which opens its details wherever it is
// pressed; as the head of its own page it stands there without a frame.
defineProps<{
  /** It heads its own page. */
  detail?: boolean
  /** Nothing goes on in it: it stands on the page's own ground. */
  inactive?: boolean
  openLabel: string
  openTitle?: string
}>()
const emit = defineEmits<{ open: [] }>()
</script>

<template>
  <article class="feature-card" :class="{ detail, inactive }">
    <button
      v-if="!detail"
      type="button"
      class="feature-card-open"
      :title="openTitle"
      :aria-label="openLabel"
      @click="emit('open')"
    />
    <slot />
  </article>
</template>

<style scoped>
.feature-card {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.5rem;
  min-width: 0;
  padding: 0.75rem;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-elevated);
}
.feature-card:not(.detail):hover {
  border-color: var(--ui-border-accented);
}
.feature-card.inactive {
  background: transparent;
}
.feature-card.detail {
  border: 0;
  border-radius: 0;
  padding: 0 var(--feature-page-gutter) 0.75rem;
  background: transparent;
}
.feature-card-open {
  position: absolute;
  z-index: 1;
  inset: 0;
  border-radius: inherit;
  cursor: pointer;
}
.feature-card-open:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: -1px;
}
/* Links and controls stand above it and keep their own actions. */
.feature-card :deep(:is(.feature-card-control, .place-link-action, .copy-id)) {
  position: relative;
  z-index: 2;
}
/* What it did lately is a well of its own, a step from the card's ground either way. */
.feature-card :deep(.feature-card-log) {
  padding: 0.5rem;
  border-radius: calc(var(--ui-radius) * 1.5);
  background: var(--ui-bg-muted);
}
</style>
