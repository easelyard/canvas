<script setup lang="ts">
defineProps<{
  title: string
  /** Said instead of the cards when the group holds nothing, when the title is worth keeping. */
  empty?: string
  rule?: boolean
}>()
</script>

<template>
  <section class="feature-group" :class="{ rule }">
    <div class="feature-group-head">
      <h2 class="feature-group-title">{{ title }}</h2>
      <slot name="actions" />
    </div>
    <p v-if="empty" class="feature-group-empty">{{ empty }}</p>
    <slot v-else />
  </section>
</template>

<style scoped>
.feature-group {
  padding: 0 var(--feature-page-gutter, 1rem) 1.25rem;
}
.feature-group-head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.5rem;
}
.feature-group-title {
  margin: 0;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
  font-weight: 500;
}
.feature-group-empty {
  margin: 0;
  padding: 0.25rem 0;
  color: var(--ui-text-dimmed);
  font-size: var(--text-xs);
}
.rule > .feature-group-head {
  margin-top: 0.75rem;
  border-top: 1px solid var(--ui-border);
  padding-top: 0.75rem;
}
</style>
