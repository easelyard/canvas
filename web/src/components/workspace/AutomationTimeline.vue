<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { AutomationEventRow, AutomationLogRow } from '../../../../shared/automation'
import { useAutomationPlace } from '../../composables/workspace/automation'
import PlaceLink from '../PlaceLink.vue'

// A session's timeline, newest first: each row its time on a rail, then what happened and where,
// or what it read and wrote on which terminals. A card shows its few latest rows; the session's
// own page, every row the log keeps.
defineProps<{ rows: AutomationLogRow[]; compact?: boolean }>()
const { t, d } = useI18n()
const place = useAutomationPlace()

const when = (time: number) => d(time, { dateStyle: 'medium', timeStyle: 'short' })
/** A row's span: one time when it is one moment, else from its first to its last. */
function span(row: AutomationLogRow) {
  if (row.to - row.from < 60_000) return when(row.from)
  return `${when(row.from)} – ${d(row.to, { timeStyle: 'short' })}`
}
function eventText(row: AutomationEventRow) {
  switch (row.event) {
    case 'start':
      return t('automation.event.start')
    case 'end':
      return t('automation.event.end', { reason: t(`automation.endReason.${row.reason}`) })
    case 'answer':
      return t(`automation.event.answer.${row.access}`, {
        answer: t(`automation.answer.${row.answer}`),
      })
    case 'trust':
      return t('automation.event.trust', { trust: t(`automation.trust.${row.trust}`) })
    case 'grant-revoked':
      return t(`automation.event.revoked.${row.access}`)
    case 'take':
      return t('automation.event.take')
    case 'release':
      return t('automation.event.release', {
        reason: t(`automation.releaseReason.${row.reason}`),
      })
    case 'refused':
      return t(`automation.event.refused.${row.because}`)
  }
}
const counts = (item: { reads: number; writes: number }) =>
  [
    item.reads && t('automation.reads', item.reads),
    item.writes && t('automation.writes', item.writes),
  ]
    .filter(Boolean)
    .join(' · ')
</script>

<template>
  <ol class="automation-timeline" :class="{ compact }">
    <li
      v-for="(row, index) in rows"
      :key="row.id"
      class="automation-entry"
      :class="{ first: index === 0, last: index === rows.length - 1 }"
    >
      <span class="automation-entry-dot" aria-hidden="true" />
      <time class="automation-entry-time">{{ span(row) }}</time>
      <ul v-if="row.kind === 'activity'" class="automation-entry-body">
        <li v-for="item in row.terminals" :key="`${item.sourceId}/${item.windowId}`">
          <PlaceLink v-bind="place(item)" /><span class="automation-counts">{{
            counts(item)
          }}</span>
        </li>
      </ul>
      <p v-else class="automation-entry-body">
        <span>{{ eventText(row) }}</span
        ><PlaceLink v-if="row.target" v-bind="place(row.target)" /><span
          v-if="row.count > 1"
          class="automation-counts"
          >{{ t('automation.times', row.count) }}</span
        >
      </p>
    </li>
  </ol>
</template>

<style scoped>
/* One rail down the left, a dot at each row's time: the newest at the top. A row is a dot column,
   then its time and its body. The dot sits on the rail, centred on the time's line; the rail runs
   from the first dot's centre to the last one's, drawn per row between its own dot and the one
   below, so it never passes an end. A list of one row has no rail. */
/* --timeline-gap is this list's row gap, which the rail crosses to reach the next dot. */
.automation-timeline {
  --timeline-gap: 10px;
  display: grid;
  gap: var(--timeline-gap);
  margin: 0;
  padding: 0;
  list-style: none;
}
.automation-timeline.compact {
  --timeline-gap: 6px;
}
.automation-entry {
  position: relative;
  display: grid;
  grid-template-columns: 7px minmax(0, 1fr);
  column-gap: 7px;
  min-width: 0;
}
/* The dot starts on the time's first line and is half its size above that line's middle. */
.automation-entry-dot {
  grid-column: 1;
  grid-row: 1;
  align-self: start;
  width: 7px;
  height: 7px;
  margin-top: calc(var(--text-xs) * 0.6 - 3px);
  border-radius: 50%;
  background: var(--ui-border-accented);
}
.automation-entry.first .automation-entry-dot {
  background: var(--ui-text-muted);
}
/* The rail runs from this dot's centre to the next row's dot, across the row gap. */
.automation-entry:not(.last) .automation-entry-dot::after {
  content: '';
  position: absolute;
  /* From this dot's bottom edge to the top edge of the next row's dot. */
  top: calc(var(--text-xs) * 0.6 + 3.5px);
  bottom: calc(-1 * var(--timeline-gap) - var(--text-xs) * 0.6 + 3.5px);
  left: 3px;
  width: 1px;
  background: var(--ui-border);
}

.automation-entry-time {
  grid-column: 2;
  grid-row: 1;
  color: var(--ui-text-dimmed);
  font-size: var(--text-xs);
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}
.automation-entry-body {
  grid-column: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 6px;
  min-width: 0;
  margin: 2px 0 0;
  padding: 0;
  list-style: none;
  color: var(--ui-text);
  font-size: var(--text-xs);
}
ul.automation-entry-body {
  display: grid;
  color: var(--ui-text-muted);
}
ul.automation-entry-body > li {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.automation-counts {
  flex: none;
  color: var(--ui-text-dimmed);
  font-variant-numeric: tabular-nums;
}
</style>
