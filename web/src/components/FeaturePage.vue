<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { ref } from 'vue'

// A Feature's list: a bar with its title and tools, then one scrolling column, and a footer when
// it pages. The Assets and Automation pages are both this, and so is a terminal's Assets list,
// compact; a page one level down (one Automation session) leads its title with the way back. One
// gutter for all of it: the title, and each row's content, start at it.
//
// Its lists are `.feature-list`s of `.feature-row`s, each led by a `.feature-row-line`: the time,
// where it belongs, and its menu (`.feature-row-menu`) at the end. A highlighted row is marked
// inside itself, taking none of its width.
defineProps<{
  title: string
  compact?: boolean
  /** The level above, which a button before the title returns to. */
  back?: string
}>()
const emit = defineEmits<{ back: [] }>()
const scroller = ref<HTMLElement>()
defineExpose({ scroller })
</script>

<template>
  <section class="feature-page" :class="{ compact }">
    <header class="feature-page-bar">
      <UButton
        v-if="back"
        class="feature-page-back"
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
        size="sm"
        :aria-label="back"
        :title="back"
        @click="emit('back')"
      />
      <h2 class="feature-page-title">{{ title }}</h2>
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
  --feature-page-gutter: 16px;
  container: feature-page / inline-size;
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.feature-page.compact {
  --feature-page-gutter: 12px;
}
.feature-page-bar {
  display: flex;
  align-items: center;
  gap: 2px;
  /* A bar without tools is as tall as one with them: a small button, its padding and border. */
  min-height: calc(1.75rem + 21px);
  padding: 10px var(--feature-page-gutter);
  border-bottom: 1px solid var(--ui-border);
}
.compact .feature-page-bar {
  min-height: 0;
  padding-block: 6px;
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
  padding: 4px 0;
}
.feature-page-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px 16px;
  padding: 8px var(--feature-page-gutter);
  border-top: 1px solid var(--ui-border);
}
/* Its pager hides itself under a short list (FeaturePager), and a footer with nothing in it would
   still draw its line: it shows only while it holds something. */
.feature-page-footer:not(:has(> *)) {
  display: none;
}
.compact .feature-page-footer {
  padding-block: 6px;
}
/* A page reads as one column, its bar lined up with it; a terminal's list keeps its width. */
.feature-page:not(.compact) .feature-page-bar {
  padding-inline: max(
    var(--feature-page-gutter),
    calc((100% - 60rem) / 2 + var(--feature-page-gutter))
  );
}
.feature-page:not(.compact) .feature-page-scroll > :deep(*) {
  width: min(100%, 60rem);
  margin-inline: auto;
}
.feature-page-scroll :deep(.feature-list) {
  margin: 0;
  padding: 0;
  list-style: none;
}
/* A row is exactly as wide as the list: what it holds wraps or narrows inside it, never past it.
   Its content starts at the gutter; hover backgrounds inside reach out by --asset-row-pad. */
.feature-page-scroll :deep(.feature-row) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 2px;
  padding: 6px calc(var(--feature-page-gutter) - var(--asset-row-pad));
}
.compact .feature-page-scroll :deep(.feature-row) {
  padding-block: 4px;
}
.feature-page-scroll :deep(.feature-row.highlighted) {
  background: var(--ui-bg-elevated);
  outline: 1px solid var(--ui-border-accented);
  outline-offset: -1px;
}
.feature-page-scroll :deep(.feature-row-line) {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding-inline: var(--asset-row-pad);
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.feature-page-scroll :deep(.feature-row-time) {
  flex: none;
}
.feature-page-scroll :deep(.feature-row-menu) {
  margin-block: -4px;
  margin-inline: auto -4px;
}
</style>
