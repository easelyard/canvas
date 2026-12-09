<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type {
  AutomationLogTarget,
  AutomationSessionView,
  AutomationTerminalView,
} from '../../../../shared/automation'
import { useTimeFormat } from '../../composables/time-format'
import { setTerminalAccess, useAutomationPlace } from '../../composables/workspace/automation'
import { rowsOf } from '../../utils/workspace/automation-entries'
import PlaceLink from '../PlaceLink.vue'
import SegmentedControl from '../SegmentedControl.vue'
import AutomationTimeline from './AutomationTimeline.vue'

// One terminal a session touched, as a card: where it is, what the session may do there now — a
// level it can change in place — and, on the terminal's own page, everything it did. The card is
// the way to that page, as a session's card is to the session. A terminal it once visited but may
// no longer touch keeps its card with no level, to grant again.
const props = defineProps<{
  session: AutomationSessionView
  terminal: AutomationTerminalView
  detail?: boolean
}>()
const emit = defineEmits<{ open: [] }>()
const { t } = useI18n()
const format = useTimeFormat()
const place = useAutomationPlace()

const ended = computed(() => !!props.session.ended)
const levels = computed(() =>
  (['none', 'read', 'take'] as const).map((value) => ({
    value,
    label: t(
      `automation.terminalAccess${value === 'none' ? 'None' : value === 'read' ? 'Read' : 'Take'}`,
    ),
    disabled: ended.value,
  })),
)
const level = computed({
  get: () => props.terminal.access ?? 'none',
  set: (value: string) =>
    void setTerminalAccess(
      props.session.id,
      props.terminal,
      value === 'none' ? null : (value as 'read' | 'take'),
    ),
})
const target = computed<AutomationLogTarget>(() => props.terminal)
/** What happened on this terminal alone, in its windows of time. */
const dots = computed(() =>
  props.session.timeline
    .map((dot) => ({ ...dot, rows: rowsOf(dot.rows, target.value) }))
    .filter((dot) => dot.rows.length),
)
const what = computed(() =>
  [
    props.terminal.reads && t('automation.reads', props.terminal.reads),
    props.terminal.writes && t('automation.writes', props.terminal.writes),
  ]
    .filter(Boolean)
    .join(' · '),
)
</script>

<template>
  <article
    class="automation-terminal"
    :class="{ inactive: !terminal.access, detail }"
    :data-window="terminal.windowId"
  >
    <header class="automation-terminal-head">
      <PlaceLink
        v-bind="{
          ...place(terminal),
          ...(terminal.taken ? { icon: 'i-lucide-hand' } : {}),
        }"
      />
      <span v-if="terminal.taken" class="automation-terminal-state">
        {{ t('automation.terminalHold') }}
      </span>
      <span v-else-if="terminal.exclusive" class="automation-terminal-state">
        {{ t('automation.terminalKept') }}
      </span>
    </header>
    <p class="automation-terminal-line">
      <span v-if="what" class="automation-terminal-what">{{ what }}</span>
      <span class="automation-terminal-when">
        {{ t('automation.terminalLast', { time: format.when(terminal.lastAt) }) }}
      </span>
    </p>
    <footer class="automation-terminal-actions">
      <SegmentedControl v-model="level" :items="levels" :label="t('automation.terminalAccess')" />
    </footer>
    <!-- The terminal's own page: every window of its work, each action under its time. -->
    <div v-if="detail" class="automation-terminal-log">
      <AutomationTimeline :dots="dots" />
    </div>
    <!-- The card leads to that page; the level above it stays where it is. -->
    <button
      v-else
      type="button"
      class="automation-terminal-open"
      :aria-label="`${t('automation.open')} ${terminal.window}`"
      @click="emit('open')"
    />
  </article>
</template>

<style scoped>
/* One card per terminal, on the page's ground: the place leads, its level closes it, and the whole
   card is the way to its page. A terminal no longer touchable is quiet, as an ended session is. */
.automation-terminal {
  position: relative;
  display: grid;
  gap: 6px;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-elevated);
}
.automation-terminal:not(.detail):hover {
  border-color: var(--ui-border-accented);
}
.automation-terminal.inactive {
  background: transparent;
}
.automation-terminal.detail {
  border: 0;
  border-radius: 0;
  padding: 4px var(--feature-page-gutter) 12px;
  background: transparent;
}
.automation-terminal-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.automation-terminal-state {
  flex: none;
  margin-inline-start: auto;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.automation-terminal-line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
  margin: 0;
  color: var(--ui-text-dimmed);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}
.automation-terminal-what {
  color: var(--ui-text-muted);
}
.automation-terminal-actions {
  position: relative;
  z-index: 1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
/* The page's way in: a button over the whole card, its controls above it. */
.automation-terminal-open {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  cursor: pointer;
}
.automation-terminal-open:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: -1px;
  border-radius: inherit;
}
.automation-terminal-log {
  display: grid;
  gap: 6px;
  margin-top: 2px;
  padding: 6px 8px;
  border-radius: calc(var(--ui-radius) * 1.5);
  background: var(--ui-bg-muted);
}
.automation-terminal.detail .automation-terminal-log {
  margin-top: 8px;
  padding: 0;
  background: transparent;
}
</style>
