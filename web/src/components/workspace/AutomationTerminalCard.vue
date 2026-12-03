<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type {
  AutomationLogTarget,
  AutomationSessionView,
  AutomationTerminalView,
} from '../../../../shared/automation'
import { setTerminalAccess, useAutomationPlace } from '../../composables/workspace/automation'
import { rowsOf } from '../../utils/workspace/automation-entries'
import PlaceLink from '../PlaceLink.vue'
import SegmentedControl from '../SegmentedControl.vue'
import AutomationTimeline from './AutomationTimeline.vue'

// One terminal a session touched, as a card: where it is, what the session may do there now — a
// level it can change in place — and what it did, its own timeline opened under it. A terminal it
// once visited but may no longer touch keeps its card with no level, to grant again.
const props = defineProps<{ session: AutomationSessionView; terminal: AutomationTerminalView }>()
const { t, d } = useI18n()
const place = useAutomationPlace()
const opened = ref(false)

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
/** The actions on this terminal, counted: what the card says before its timeline opens. */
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
const when = (time: number) => d(time, { dateStyle: 'medium', timeStyle: 'short' })
</script>

<template>
  <article
    class="automation-terminal"
    :class="{ inactive: !terminal.access }"
    :data-window="terminal.windowId"
  >
    <header class="automation-terminal-head">
      <PlaceLink
        v-bind="{
          ...place(terminal),
          ...(terminal.taken ? { icon: 'i-lucide-hand' } : {}),
        }"
      />
      <span v-if="terminal.taken" class="automation-terminal-state">{{
        t('automation.terminalHold')
      }}</span>
      <span v-else-if="terminal.exclusive" class="automation-terminal-state">{{
        t('automation.terminalKept')
      }}</span>
    </header>
    <p class="automation-terminal-line">
      <span v-if="what" class="automation-terminal-what">{{ what }}</span>
      <span class="automation-terminal-when">{{
        t('automation.terminalLast', { time: when(terminal.lastAt) })
      }}</span>
    </p>
    <footer class="automation-terminal-actions">
      <SegmentedControl v-model="level" :items="levels" :label="t('automation.terminalAccess')" />
      <UButton
        color="neutral"
        variant="ghost"
        size="xs"
        :icon="opened ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
        :label="t('automation.terminalTimeline')"
        :aria-expanded="opened"
        @click="opened = !opened"
      />
    </footer>
    <!-- The terminal's own timeline, its actions counted first and then each window in time. -->
    <div v-if="opened" class="automation-terminal-log">
      <AutomationTimeline :dots="dots" />
    </div>
  </article>
</template>

<style scoped>
/* One card per terminal, on the page's ground: the place leads, its level and its timeline close
   it. A terminal no longer touchable is quiet, as an ended session is. */
.automation-terminal {
  display: grid;
  gap: 6px;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-elevated);
}
.automation-terminal.inactive {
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
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.automation-terminal-actions > :last-child {
  margin-inline-start: auto;
}
.automation-terminal-log {
  display: grid;
  gap: 6px;
  margin-top: 2px;
  padding: 6px 8px;
  border-radius: calc(var(--ui-radius) * 1.5);
  background: var(--ui-bg-muted);
}
</style>
