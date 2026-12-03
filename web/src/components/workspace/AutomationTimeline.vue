<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { AutomationEventRow, AutomationLogRow } from '../../../../shared/automation'
import { useAutomationPlace } from '../../composables/workspace/automation'
import PlaceLink from '../PlaceLink.vue'

// A session's timeline, newest first: each row its time on a rail, then what happened and where,
// or what it read and wrote on which terminals. A card shows its few latest rows; the session's
// own page, every row the log keeps.
const props = defineProps<{ rows: AutomationLogRow[]; compact?: boolean }>()
const { t, d } = useI18n()
const place = useAutomationPlace()

const when = (time: number) => d(time, { dateStyle: 'medium', timeStyle: 'short' })
/** The clock alone: a card states the day once, above its rows. */
const clock = (time: number) => d(time, { timeStyle: 'short' })
/**
 * A row's span: one time when it is one moment, else from its first to its last. A card shows the
 * clock alone, its rows under one date; a session's page writes the date on each row.
 */
function span(row: AutomationLogRow) {
  const said = props.compact ? clock : when
  if (row.to - row.from < 60_000) return said(row.from)
  return `${said(row.from)} – ${said(row.to)}`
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
      <div class="automation-entry-line">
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
      </div>
    </li>
  </ol>
</template>

<style scoped>
/* One rail down the left, a dot at each row's time: the newest at the top. A row is a dot column
   and a line; the dot is centred on the time's line, and the rail runs from this dot's centre to
   the next one's, across the row gap, so it starts and ends at a dot and passes neither. A list
   of one row has no rail. A card packs each row into one line: its time, then what happened. */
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
/* A card's row: time first, then what happened, on the one line; longer rows wrap below. */
.compact .automation-entry-line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
}
.automation-entry-time {
  color: var(--ui-text-dimmed);
  font-size: var(--text-xs);
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.automation-entry-body {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 6px;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  color: var(--ui-text);
  font-size: var(--text-xs);
}
ul.automation-entry-body {
  display: grid;
  color: var(--ui-text-muted);
}
.compact ul.automation-entry-body {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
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
