<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AutomationDot, AutomationLogTarget } from '../../../../shared/automation'
import type { TimelineMode } from '../../composables/workspace/automation-timeline-mode'
import { useTimelineMode } from '../../composables/workspace/automation-timeline-mode'
import { useAutomationPlace } from '../../composables/workspace/automation'
import { useTimeFormat } from '../../composables/time-format'
import {
  entriesOf,
  entryLabel,
  rawEntriesOf,
  summaryOfRows,
  type AutomationEntry,
} from '../../utils/workspace/automation-entries'
import PlaceLink from '../PlaceLink.vue'
import SegmentedControl from '../SegmentedControl.vue'

// A session's timeline in time windows: each dot is one stretch of work, its time on a rail, then
// what happened in it. A card packs a dot into one line — what was done, counted — and cuts it
// with an ellipsis; a session's page lists each action under the dot, the ones that matter most
// first, or every row as it was written, by time. The rows of one window are merged by action, so
// a burst is one line, not one per row; the raw mode keeps every row.
const props = defineProps<{ dots: AutomationDot[]; compact?: boolean }>()
const { t } = useI18n()
const time = useTimeFormat()
const place = useAutomationPlace()
const mode = useTimelineMode()
const modes = computed<{ value: TimelineMode; label: string }[]>(() => [
  { value: 'time', label: t('automation.timelineTime') },
  { value: 'raw', label: t('automation.timelineRaw') },
])

/** A dot's span: one time when it is one moment, else from its first to its last. */
function span(dot: AutomationDot) {
  const said = props.compact ? time.clock : time.when
  return dot.to - dot.from < 60_000 ? said(dot.from) : `${said(dot.from)} – ${said(dot.to)}`
}
const label = (entry: AutomationEntry) => entryLabel(entry, t)
const counted = (entry: AutomationEntry) =>
  entry.count > 1 && entry.kind !== 'read' && entry.kind !== 'write'
/** A card's line: the window's actions folded into their kinds, counted, most telling first. */
const summary = (dot: AutomationDot) =>
  summaryOfRows(dot.rows)
    .map(({ kind, count }) => t(`automation.summary.${kind}`, { count }))
    .join(' · ')
const entryKey = (entry: AutomationEntry, index: number) =>
  `${entry.kind}:${entry.target?.runtimeId ?? ''}/${entry.target?.windowId ?? ''}:${index}`
const target = (entry: AutomationEntry): AutomationLogTarget | undefined => entry.target
/** Every row of every window, in the order the server kept them: newest first. */
const raw = computed(() => rawEntriesOf(props.dots.flatMap((dot) => dot.rows)))
</script>

<template>
  <div class="automation-timeline-wrap" :class="{ compact }">
    <!-- A page keeps one choice for every session and terminal: folded by time, or as written. -->
    <div v-if="!compact" class="automation-timeline-head">
      <SegmentedControl v-model="mode" :items="modes" :label="t('automation.timeline')" />
    </div>
    <ol v-if="!compact && mode === 'raw'" class="automation-raw">
      <li v-for="entry in raw" :key="entry.key" class="automation-raw-row">
        <time class="automation-raw-time">{{ time.when(entry.at) }}</time>
        <span class="automation-raw-what">{{ label(entry) }}</span>
        <PlaceLink v-if="target(entry)" v-bind="place(target(entry)!)" />
        <span v-if="counted(entry)" class="automation-counts">×{{ entry.count }}</span>
      </li>
    </ol>
    <ol v-else class="automation-timeline" :class="{ compact }">
      <li
        v-for="(dot, index) in dots"
        :key="dot.id"
        class="automation-entry"
        :class="{ first: index === 0, last: index === dots.length - 1 }"
      >
        <span class="automation-entry-dot" aria-hidden="true" />
        <div class="automation-entry-line">
          <time class="automation-entry-time">{{ span(dot) }}</time>
          <!-- A card keeps its dot on one line, cut with an ellipsis when it is long. -->
          <span v-if="compact" class="automation-summary" :title="summary(dot)">
            {{ summary(dot) }}
          </span>
          <ul v-else class="automation-entry-body">
            <li v-for="(entry, at) in entriesOf(dot.rows)" :key="entryKey(entry, at)">
              <span>{{ label(entry) }}</span>
              <PlaceLink v-if="target(entry)" v-bind="place(target(entry)!)" />
              <span v-if="counted(entry)" class="automation-counts">×{{ entry.count }}</span>
            </li>
          </ul>
        </div>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.automation-timeline-wrap {
  display: grid;
  gap: 8px;
  min-width: 0;
}
/* A page's timeline is a section of its own: the mode switch closes its head, the rows below. */
.automation-timeline-head {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 4px;
}
/* One rail down the left, a dot at each window's time: the newest at the top. A row is a dot
   column and a line; the dot is centred on the time's line, and the rail runs from this dot's
   centre to the next one's, across the row gap, so it starts and ends at a dot and passes
   neither. A list of one row has no rail. */
.automation-timeline {
  --timeline-gap: 10px;
  display: grid;
  gap: var(--timeline-gap);
  margin: 0;
  padding: 0;
  list-style: none;
}
.automation-timeline.compact {
  --timeline-gap: 4px;
}
/* The raw form keeps every row: time first, then its own words, wrapping as a sentence does. */
.automation-raw {
  display: grid;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--text-xs);
}
.automation-raw-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
  min-width: 0;
  color: var(--ui-text-muted);
}
.automation-raw-time {
  flex: none;
  color: var(--ui-text-dimmed);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.automation-raw-what {
  color: var(--ui-text);
}
/* The row carries the time's own type, so its first line box is the row's first line box: the dot
   centres on that line, not on a strut its parent's type would add above it. */
.automation-entry {
  position: relative;
  display: grid;
  grid-template-columns: 7px minmax(0, 1fr);
  column-gap: 8px;
  min-width: 0;
  font-size: var(--text-xs);
  line-height: 1.2;
}
/* From this row's dot centre to the next row's: the dot's centre lies on the time's first line. */
.automation-entry:not(.last)::before {
  content: '';
  position: absolute;
  left: 3px;
  /* The line box's middle, and the same point in the row below. */
  top: calc(1lh / 2);
  bottom: calc(-1 * var(--timeline-gap) - 1lh / 2);
  width: 1px;
  background: var(--ui-border);
}
/* The dot rides above the rail, so the rail's ends hide under the dots they meet. */
.automation-entry-dot {
  position: relative;
  z-index: 1;
  grid-column: 1;
  grid-row: 1;
  width: 7px;
  height: 7px;
  /* One line box, less the dot: half of what is left above it centres the dot on the line. */
  margin-top: calc((1lh - 7px) / 2);
  border-radius: 50%;
  background: var(--ui-border-accented);
}
.automation-entry.first .automation-entry-dot {
  background: var(--ui-text-muted);
}
.automation-entry-line {
  display: grid;
  gap: 2px;
  min-width: 0;
}
/* A card's row: time first, then the window's actions on one line that never wraps. Only the
   sides clip: the line's own height is the type's, and a descender reaching below it (a g, a y)
   is the type's to draw, not the clip's to cut. */
.compact .automation-entry-line {
  display: flex;
  flex-wrap: nowrap;
  align-items: baseline;
  gap: 8px;
}
.compact .automation-summary {
  min-width: 0;
  overflow-x: clip;
  color: var(--ui-text);
  white-space: nowrap;
  text-overflow: ellipsis;
}
.automation-entry-time {
  flex: none;
  color: var(--ui-text-dimmed);
  font-size: var(--text-xs);
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.automation-entry-body {
  display: grid;
  gap: 2px;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  color: var(--ui-text-muted);
}
.automation-entry-body > li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.automation-entry-body > li > :first-child {
  color: var(--ui-text);
}
.automation-counts {
  flex: none;
  color: var(--ui-text-dimmed);
  font-variant-numeric: tabular-nums;
}
</style>
