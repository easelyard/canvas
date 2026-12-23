<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  automationPresets,
  type AutomationSessionView,
  type AutomationPreset,
} from '../../../../shared/automation'
import type { ProgramStatus } from '../../../../shared/status'
import {
  endSession,
  setSessionPreset,
  takeBackAll,
  useAutomation,
  useAutomationPlace,
} from '../../composables/automation/automation'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { useTimeFormat } from '../../composables/time-format'
import CopyId from '../CopyId.vue'
import PlaceLink from '../PlaceLink.vue'
import StatusDot from '../StatusDot.vue'
import SegmentedControl from '../SegmentedControl.vue'
import AutomationTimeline from './AutomationTimeline.vue'

// One session as a card: its dot (at work, idle, or ended), name and id, where and when it began,
// what it holds and did lately, its newest rows, and what a person does to it: its preset, 收回 of
// everything it holds, its end. On the page's list the whole card leads to the session; on the
// session's own page it heads it, with each terminal it holds or may use and its timeline below.
const props = defineProps<{ session: AutomationSessionView; detail?: boolean }>()
const emit = defineEmits<{ remove: [] }>()
const { t } = useI18n()
const format = useTimeFormat()
const { route } = useCanvasScene()
const automation = useAutomation()
const place = useAutomationPlace()

const edits = computed(
  () => automation.summary.value?.edits?.filter((e) => e.sessionId === props.session.id) ?? [],
)
const ended = computed(() => props.session.ended)
const status = computed<ProgramStatus>(() => {
  if (ended.value) return 'unknown'
  const state = automation.sessions.value.find((item) => item.id === props.session.id)?.state
  return state === 'active' ? 'working' : 'idle'
})
/** When it last worked, or ended: the clock alone, the line's first time already naming the day. */
const last = computed(() => format.clock(props.session.ended?.at ?? props.session.activeAt))
const presets = computed(() =>
  automationPresets.map((value) => ({ value, label: t(`automation.preset.${value}`) })),
)
const setPreset = (preset: AutomationPreset) => void setSessionPreset(props.session.id, preset)
const origin = computed(() => place(props.session))
</script>

<template>
  <article
    class="automation-card"
    :class="{ inactive: ended, detail }"
    :data-session="session.id"
    :aria-label="session.name"
  >
    <button
      v-if="!detail"
      type="button"
      class="automation-card-open"
      :aria-label="session.name"
      @click="route.feature('automation', session.id)"
    />
    <header>
      <StatusDot :status="status" :title="ended ? t('automation.ended') : undefined" decorative />
      <span class="automation-card-name">{{ session.name }}</span>
      <PlaceLink class="ms-auto max-w-1/2" v-bind="origin" />
      <!-- What the page keeps of it is a record, and a record a person may choose to forget. -->
      <UButton
        v-if="ended"
        icon="i-lucide-trash-2"
        color="error"
        variant="ghost"
        size="xs"
        class="automation-card-remove"
        :aria-label="t('automation.forget')"
        :title="t('automation.forget')"
        @click="emit('remove')"
      />
    </header>
    <!-- When it ran: from its start to its last work, or to its end and why; the id closes it. -->
    <p class="automation-card-when">
      <span class="automation-card-span">
        <time>{{ format.when(session.createdAt) }}</time>
        <span aria-hidden="true">–</span>
        <time>{{ last }}</time>
      </span>
      <CopyId :id="session.id" />
    </p>
    <AutomationTimeline
      v-if="!detail && session.timeline.length"
      :dots="session.timeline"
      mode="compact"
      class="automation-card-log"
    />
    <footer v-if="!ended" class="automation-card-actions">
      <SegmentedControl
        :model-value="session.preset"
        :items="presets"
        :label="t('automation.presetOf', { name: session.name })"
        @update:model-value="setPreset"
      />
      <div class="ms-auto flex items-center gap-1.5">
        <UButton
          v-if="session.takeovers.length || edits.some((e) => e.active)"
          color="neutral"
          variant="outline"
          size="xs"
          icon="i-lucide-hand"
          :label="t('automation.takeBackAll')"
          @click="takeBackAll(session, edits)"
        />
        <UButton
          color="error"
          variant="solid"
          size="xs"
          icon="i-lucide-circle-stop"
          :label="t('automation.end')"
          @click="endSession(session.id)"
        />
      </div>
    </footer>
  </article>
</template>

<style scoped>
.automation-card {
  gap: 0.5rem;
}
.automation-card-name {
  min-width: 0;
  overflow: hidden;
  color: var(--ui-text-highlighted);
  font-size: var(--text-sm);
  font-weight: 600;
  text-align: start;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.inactive .automation-card-name {
  color: var(--ui-text-muted);
}
.automation-card-when > :last-child {
  flex: none;
  margin-inline-start: auto;
}
.automation-card-when {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
  margin: 0;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}
.automation-card-span {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.25rem 0.5rem;
  min-width: 0;
}
/* A card's log is a well of its own, a step from the card's ground either way: darker on a card
   that runs, lighter on an ended card that stands on the page itself. Tight: one line a row. */
.automation-card-log {
  margin-top: 0.25rem;
  padding: 0.5rem 0.5rem;
  border-radius: calc(var(--ui-radius) * 1.5);
  background: var(--ui-bg-muted);
}
</style>
