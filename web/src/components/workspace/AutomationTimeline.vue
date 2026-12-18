<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AutomationDot } from '../../../../shared/automation'
import type { TimelineMode } from '../../composables/workspace/automation-timeline-mode'
import { useAutomationPlace } from '../../composables/workspace/automation'
import { useTimeFormat } from '../../composables/time-format'
import FeatureTimeline from '../FeatureTimeline.vue'
import {
  entriesOf,
  entryLabel,
  rawEntriesOf,
  summaryOfRows,
  type AutomationEntry,
} from '../../utils/workspace/automation-entries'
import PlaceLink from '../PlaceLink.vue'

// A session's timeline in time windows: each dot is one stretch of work, its time on a rail, then
// what happened in it. A card packs a dot into one line — what was done, counted — and cuts it
// with an ellipsis; a session's page lists each action under the dot, the ones that matter most
// first, or every row as it was written, by time. The rows of one window are merged by action, so
// a burst is one line, not one per row; the raw mode keeps every row.
const props = defineProps<{ dots: AutomationDot[]; mode: TimelineMode | 'compact' }>()
const { t } = useI18n()
const place = useAutomationPlace()
const time = useTimeFormat()
const compact = computed(() => props.mode === 'compact')

const label = (entry: AutomationEntry) => entryLabel(entry, t)
const counted = (entry: AutomationEntry) =>
  entry.count > 1 && entry.kind !== 'read' && entry.kind !== 'write'
/** A card's line: the window's actions folded into their kinds, counted, most telling first. */
const summaries = computed(() =>
  compact.value ? props.dots.map((dot) => summaryOfRows(dot.rows, t)) : [],
)
const entryKey = (entry: AutomationEntry, index: number) =>
  `${entry.kind}:${entry.target?.runtimeId ?? ''}/${entry.target?.windowId ?? ''}:${index}`
/** Every row of every window, in the order the server kept them: newest first. */
const raw = computed(() => rawEntriesOf(props.dots.flatMap((dot) => dot.rows)))
</script>

<template>
  <ol v-if="mode === 'raw'" class="automation-raw">
    <li v-for="entry in raw" :key="entry.key" class="automation-raw-row">
      <time class="automation-raw-time">{{ time.when(entry.at) }}</time>
      <span class="automation-raw-what">{{ label(entry) }}</span>
      <PlaceLink v-if="entry.target" v-bind="place(entry.target)" />
      <span v-if="counted(entry)" class="automation-counts">×{{ entry.count }}</span>
    </li>
  </ol>
  <FeatureTimeline v-else v-slot="{ dot, index }" :dots="dots" :compact="compact">
    <!-- A card keeps its dot on one line, cut with an ellipsis when it is long. -->
    <span v-if="compact" class="automation-summary" :title="summaries[index]">
      {{ summaries[index] }}
    </span>
    <ul v-else class="automation-entry-body">
      <li v-for="(entry, at) in entriesOf(dot.rows)" :key="entryKey(entry, at)">
        <span>{{ label(entry) }}</span>
        <PlaceLink v-if="entry.target" v-bind="place(entry.target)" />
        <span v-if="counted(entry)" class="automation-counts">×{{ entry.count }}</span>
      </li>
    </ul>
  </FeatureTimeline>
</template>

<style scoped>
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
.automation-summary {
  min-width: 0;
  overflow-x: clip;
  color: var(--ui-text);
  white-space: nowrap;
  text-overflow: ellipsis;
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
