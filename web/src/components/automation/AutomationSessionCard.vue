<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { automationPresets, type AutomationSessionView } from '../../../../shared/automation'
import type { ProgramStatus } from '../../../../shared/status'
import {
  deleteSession,
  endSession,
  setSessionPreset,
  takeBackAll,
} from '../../composables/automation/actions'
import { useAutomation, useAutomationPlace } from '../../composables/automation/automation'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { useTimeFormat } from '../../composables/time-format'
import CopyId from '../CopyId.vue'
import FeatureCard from '../feature/FeatureCard.vue'
import PlaceLink from '../PlaceLink.vue'
import StatusDot from '../StatusDot.vue'
import SegmentedControl from '../SegmentedControl.vue'
import AutomationTimeline from './AutomationTimeline.vue'

// One session as a card: its dot (at work, idle, or ended), name and id, where and when it began,
// its newest rows, and what a person does to it: set its preset, take back all it holds, end it. On
// the page's list the whole card leads to the session; on the session's own page it heads it.
const props = defineProps<{ session: AutomationSessionView; detail?: boolean }>()
const { t } = useI18n()
const format = useTimeFormat()
const { route } = useCanvasScene()
const automation = useAutomation()
const place = useAutomationPlace()

const edits = computed(
  () =>
    automation.summary.value?.edits?.filter((edit) => edit.sessionId === props.session.id) ?? [],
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
</script>

<template>
  <FeatureCard
    :detail="detail"
    :inactive="!!ended"
    :open-label="session.name"
    :data-session="session.id"
    :aria-label="session.name"
    @open="route.feature('automation', session.id)"
  >
    <header class="flex min-w-0 items-center gap-2">
      <StatusDot :status="status" :title="ended ? t('automation.ended') : undefined" decorative />
      <span
        class="truncate text-sm/normal font-semibold"
        :class="ended ? 'text-muted' : 'text-highlighted'"
      >
        {{ session.name }}
      </span>
      <PlaceLink class="ms-auto max-w-1/2" v-bind="place(session)" />
      <UButton
        v-if="ended"
        icon="i-lucide-trash-2"
        color="error"
        variant="ghost"
        size="xs"
        class="feature-card-control"
        :aria-label="t('automation.forget')"
        :title="t('automation.forget')"
        @click="deleteSession(session)"
      />
    </header>
    <!-- When it ran: from its start to its last work, or to its end. -->
    <p class="flex min-w-0 items-center gap-2 text-xs/normal text-muted tabular-nums">
      <span class="flex min-w-0 flex-auto flex-wrap items-baseline gap-x-2 gap-y-1">
        <time>{{ format.when(session.createdAt) }}</time>
        <span aria-hidden="true">–</span>
        <time>{{ last }}</time>
      </span>
      <CopyId :id="session.id" class="ms-auto flex-none" />
    </p>
    <AutomationTimeline
      v-if="!detail && session.timeline.length"
      :dots="session.timeline"
      mode="compact"
      class="feature-card-log mt-1!"
    />
    <footer v-if="!ended" class="feature-card-control flex flex-wrap items-center gap-2">
      <SegmentedControl
        :model-value="session.preset"
        :items="presets"
        :label="t('automation.presetOf', { name: session.name })"
        @update:model-value="setSessionPreset(session.id, $event)"
      />
      <div class="ms-auto flex items-center gap-1.5">
        <UButton
          v-if="session.takeovers.length || edits.some((edit) => edit.active)"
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
  </FeatureCard>
</template>
