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
    <!-- The title names the group; an action beside it acts on the group as a whole. -->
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
  padding: 0 var(--feature-page-gutter, 16px) 20px;
}
.feature-group:first-child {
  padding-top: 4px;
}
.feature-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.feature-group-title {
  margin: 0;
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
/* A group below another starts a section: room above the line, the line itself fading at both
   ends, then its title close to the cards it names, so the title belongs to them rather than to
   the space above. The line sits nearer the title than the group before it: it opens this one. */
.feature-group.rule {
  margin-top: 12px;
  padding-top: 12px;
  background: linear-gradient(
      to right,
      transparent,
      var(--ui-border) 15%,
      var(--ui-border) 85%,
      transparent
    )
    top / 100% 1px no-repeat;
}
</style>
