<script setup lang="ts">
// A titled group of a Feature's list: what runs, what ran, the terminals of a session. A group
// with nothing in it says so on one quiet line, so the title still answers whether anything is
// there. A group below another is set apart by a hairline that fades at both ends, never a rule
// across the page at full strength.
defineProps<{
  title: string
  /** Said instead of the cards when the group holds nothing, when the title is worth keeping. */
  empty?: string
  /** The group follows another: a fading hairline above it. */
  rule?: boolean
}>()
</script>

<template>
  <section class="feature-group" :class="{ rule }">
    <h2 class="feature-group-title">{{ title }}</h2>
    <p v-if="empty" class="feature-group-empty">{{ empty }}</p>
    <slot v-else />
  </section>
</template>

<style scoped>
.feature-group {
  padding: 0 var(--feature-page-gutter, 16px) 20px;
}
.feature-group:first-child {
  padding-top: 4px;
}
.feature-group-title {
  margin: 0 0 8px;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
  font-weight: 500;
}
.feature-group-empty {
  margin: 0;
  padding: 2px 0;
  color: var(--ui-text-dimmed);
  font-size: var(--text-xs);
}
.feature-group.rule {
  margin-top: 4px;
  padding-top: 20px;
  border-top: 1px solid transparent;
  background: linear-gradient(color-mix(in oklab, var(--ui-border) 55%, transparent), transparent)
    top / 100% 1px no-repeat;
}
</style>
