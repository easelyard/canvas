<script setup lang="ts" generic="T extends { id: number; from: number; to: number }">
import { useTimeFormat } from '../../composables/time-format'

const props = defineProps<{ dots: T[]; compact?: boolean }>()
const time = useTimeFormat()

function span(dot: T) {
  const said = props.compact ? time.clock : time.when
  return dot.to - dot.from < 60_000 ? said(dot.from) : `${said(dot.from)} – ${said(dot.to)}`
}
</script>

<template>
  <ol class="feature-timeline" :class="{ compact }">
    <li
      v-for="(dot, index) in dots"
      :key="dot.id"
      class="feature-entry"
      :class="{ first: index === 0, last: index === dots.length - 1 }"
    >
      <span class="feature-entry-dot" aria-hidden="true" />
      <div class="feature-entry-line">
        <time class="feature-entry-time">{{ span(dot) }}</time>
        <slot :dot="dot" :index="index" />
      </div>
    </li>
  </ol>
</template>

<style scoped>
/* One rail down the left, a dot at each window's time: the newest at the top. A row is a dot
   column and a line; the dot is centred on the time's line, and the rail runs from this dot's
   centre to the next one's, across the row gap, so it starts and ends at a dot and passes
   neither. A list of one row has no rail. */
.feature-timeline {
  --timeline-gap: 0.75rem;
  min-width: 0;
  display: grid;
  gap: var(--timeline-gap);
  margin: 0;
  padding: 0;
  list-style: none;
}
.feature-timeline.compact {
  --timeline-gap: 0.25rem;
}
/* The row carries the time's own type, so its first line box is the row's first line box: the dot
   centres on that line, not on a strut its parent's type would add above it. */
.feature-entry {
  position: relative;
  display: grid;
  grid-template-columns: 0.5rem minmax(0, 1fr);
  column-gap: 0.5rem;
  min-width: 0;
  font-size: var(--text-xs);
  line-height: 1.2;
}
/* From this row's dot centre to the next row's: the dot's centre lies on the time's first line. */
.feature-entry:not(.last)::before {
  content: '';
  position: absolute;
  left: calc(0.25rem - 0.5px);
  /* The line box's middle, and the same point in the row below. */
  top: calc(1lh / 2);
  bottom: calc(-1 * var(--timeline-gap) - 1lh / 2);
  width: 1px;
  background: var(--ui-border);
}
/* The dot rides above the rail, so the rail's ends hide under the dots they meet. */
.feature-entry-dot {
  position: relative;
  grid-column: 1;
  grid-row: 1;
  width: 0.5rem;
  height: 0.5rem;
  /* One line box, less the dot: half of what is left above it centres the dot on the line. */
  margin-top: calc((1lh - 0.5rem) / 2);
  border-radius: 50%;
  background: var(--ui-border-accented);
}
.feature-entry.first .feature-entry-dot {
  background: var(--ui-text-muted);
}
.feature-entry-line {
  display: grid;
  gap: 0.25rem;
  min-width: 0;
}
/* A card's row: time first, then the window's actions on one line that never wraps. Only the
   sides clip: the line's own height is the type's, and a descender reaching below it (a g, a y)
   is the type's to draw, not the clip's to cut. */
.compact .feature-entry-line {
  display: flex;
  flex-wrap: nowrap;
  align-items: baseline;
  gap: 0.5rem;
}
.feature-entry-time {
  flex: none;
  color: var(--ui-text-dimmed);
  font-size: var(--text-xs);
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
