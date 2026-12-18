<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AutomationSessionView, AutomationTerminalView } from '../../../../shared/automation'
import { useTimeFormat } from '../../composables/time-format'
import { setTerminalAccess, useAutomationPlace } from '../../composables/workspace/automation'
import PlaceLink from '../PlaceLink.vue'
import SegmentedControl from '../SegmentedControl.vue'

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
    class="automation-card automation-terminal"
    :class="{ inactive: !terminal.access, detail }"
    :data-window="terminal.windowId"
  >
    <button
      v-if="!detail"
      type="button"
      class="automation-card-open"
      :aria-label="`${t('automation.open')} ${terminal.window}`"
      @click="emit('open')"
    />
    <header>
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
    <footer class="automation-card-actions">
      <SegmentedControl v-model="level" :items="levels" :label="t('automation.terminalAccess')" />
    </footer>
  </article>
</template>

<style scoped>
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
</style>
