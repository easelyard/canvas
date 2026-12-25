<script setup lang="ts">
import { useTemplateRef } from 'vue'

// A Feature's list: one scrolling column, with an optional compact bar (a terminal's Assets list)
// and a footer when it pages. Global Assets and Automation pages merge their bar into the
// application header, so they omit `title` and `#tools`. One gutter for all of it: each row's
// content starts at it.
//
// Its lists are `.feature-list`s of `.feature-row`s, each led by a `.feature-row-line`: the time,
// where it belongs, and its menu (`.feature-row-menu`) at the end. A highlighted row is marked
// inside itself, taking none of its width. Its cards are FeatureCards in a `.feature-cards` grid.
defineProps<{
  title?: string
  compact?: boolean
}>()
const scroller = useTemplateRef<HTMLElement>('scroller')
defineExpose({ scroller })
</script>

<template>
  <section class="feature-page" :class="{ compact }">
    <header v-if="title || $slots.tools" class="feature-page-bar">
      <h2 v-if="title" class="feature-page-title">{{ title }}</h2>
      <!-- Toolbar buttons as everywhere in the app (the composer, card headers): ghost, neutral. -->
      <slot name="tools" />
    </header>
    <slot name="status" />
    <div ref="scroller" class="feature-page-scroll"><slot /></div>
    <footer v-if="$slots.footer" class="feature-page-footer"><slot name="footer" /></footer>
  </section>
</template>

<style scoped>
.feature-page {
  --feature-page-gutter: 1rem;
  container: feature-page / inline-size;
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.feature-page.compact {
  --feature-page-gutter: 0.75rem;
}
.feature-page-bar {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.5rem var(--feature-page-gutter);
  border-bottom: 1px solid var(--ui-border);
}
/* A narrow bar keeps the heading whole: its buttons drop their words, keeping their names. */
@container feature-page (width < 36rem) {
  .feature-page-bar :deep([data-slot='label']) {
    display: none;
  }
}
.feature-page-title {
  min-width: 0;
  margin-inline-end: auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-sm);
  font-weight: 600;
}
.feature-page-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 1.25rem 0 1.5rem;
}
.feature-page:not(.compact) .feature-page-scroll {
  scrollbar-gutter: stable both-edges;
}
.compact .feature-page-scroll {
  padding: 0.25rem 0;
}
.feature-page-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.5rem 1rem;
  padding: 0.5rem var(--feature-page-gutter);
  border-top: 1px solid var(--ui-border);
}
/* Its pager hides itself under a short list (FeaturePager), and a footer with nothing in it would
   still draw its line: it shows only while it holds something. */
.feature-page-footer:not(:has(> *)) {
  display: none;
}
.compact .feature-page-footer {
  padding-block: 0.5rem;
}
/* A global page reads as one centred column; a terminal's list keeps its width. */
.feature-page:not(.compact) .feature-page-scroll > :deep(*) {
  width: min(100%, 60rem);
  margin-inline: auto;
}
.feature-page-scroll :deep(.feature-list) {
  margin: 0;
  padding: 0;
  list-style: none;
}
/* As many cards across as fit, each at least a phone's width. */
.feature-page-scroll :deep(.feature-cards) {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
  gap: 0.75rem;
}
/* A row is exactly as wide as the list: what it holds wraps or narrows inside it, never past it.
   Its content starts at the gutter; hover backgrounds inside reach out by --asset-row-pad. */
.feature-page-scroll :deep(.feature-row) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.25rem;
  padding: 0.5rem calc(var(--feature-page-gutter) - var(--asset-row-pad));
}
.compact .feature-page-scroll :deep(.feature-row) {
  padding-block: 0.25rem;
}
.feature-page-scroll :deep(.feature-row.highlighted) {
  background: var(--ui-bg-elevated);
  outline: 1px solid var(--ui-border-accented);
  outline-offset: -1px;
}
.feature-page-scroll :deep(.feature-row-line) {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
  padding-inline: var(--asset-row-pad);
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.feature-page-scroll :deep(.feature-row-time) {
  flex: none;
}
.feature-page-scroll :deep(.feature-row-menu) {
  margin-block: -0.25rem;
  margin-inline: auto -0.25rem;
}
</style>
