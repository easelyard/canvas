<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AutomationPrompt, AutomationTerminalView } from '../../../../shared/automation'
import { useMobileLayout } from '../../composables/mobile-layout'
import {
  answerPrompt,
  promptAnswers,
  showSession,
  useAutomation,
  useAutomationPlace,
  useAutomationSession,
  useAutomationSessions,
  usePromptTitle,
} from '../../composables/workspace/automation'
import { usePageSize } from '../../composables/paged-list'
import { useWorkspaceStore } from '../../stores/workspace'
import FeatureEmpty from '../FeatureEmpty.vue'
import FeaturePage from '../FeaturePage.vue'
import FeaturePager from '../FeaturePager.vue'
import PlaceLink from '../PlaceLink.vue'
import AutomationGrantDialog from './AutomationGrantDialog.vue'
import AutomationSessionCard from './AutomationSessionCard.vue'
import AutomationTerminalCard from './AutomationTerminalCard.vue'
import AutomationTimeline from './AutomationTimeline.vue'

// Automation in two levels. The page: requests waiting for a person, then every session as a card,
// those that run first, a page at a time. A session (`focus`): its card, with what it holds and
// may do, then its whole timeline, newest first.
const props = defineProps<{ focus?: string }>()
const { t, d } = useI18n()
const touch = useMobileLayout()
const automation = useAutomation()
const workspace = useWorkspaceStore()
const place = useAutomationPlace()
const frame = ref<InstanceType<typeof FeaturePage>>()

const page = ref(1)
const size = usePageSize('canvas:automation:page-size')
watch(size, () => (page.value = 1))
const { result } = useAutomationSessions(() => ({ size: size.value, page: page.value }))
const sessions = computed(() => result.value?.items ?? [])
// Sessions that run are live state, shown whole above the history; only ended ones are paged.
const running = computed(() => sessions.value.filter((session) => !session.ended))
const ended = computed(() => sessions.value.filter((session) => session.ended))
const total = computed(() => result.value?.total ?? 0)
watch(
  result,
  (value) => {
    if (value) page.value = value.page
  },
  { flush: 'post' },
)
watch([page, () => props.focus], () => frame.value?.scroller?.scrollTo({ top: 0 }))

const session = useAutomationSession(() => props.focus ?? '')
// A session the page no longer keeps leaves its own page for the list.
watch(session, (value) => {
  if (props.focus && value === null) showSession()
})
// The session's page is its terminals: those it may touch now, then those it once visited. Each
// carries what it may do there and its own timeline; the session's own timeline keeps what
// happened outside any terminal — its start and end, and its trust.
const authorized = computed(() =>
  (session.value?.terminals ?? []).filter((terminal) => terminal.access || terminal.taken),
)
const visited = computed(() =>
  (session.value?.terminals ?? []).filter((terminal) => !terminal.access && !terminal.taken),
)
const sessionDots = computed(() =>
  (session.value?.timeline ?? [])
    .map((dot) => ({
      ...dot,
      rows: dot.rows.filter((row) => row.kind === 'event' && !row.target),
    }))
    .filter((dot) => dot.rows.length),
)
const granting = ref(false)
/** The terminal whose own page is open, under its session's. */
const terminal = ref<AutomationTerminalView>()
const activeTerminal = computed(() => {
  const picked = terminal.value
  if (!picked) return
  return (
    session.value?.terminals.find(
      (item) => item.sourceId === picked.sourceId && item.windowId === picked.windowId,
    ) ?? picked
  )
})
watch(
  () => props.focus,
  () => (terminal.value = undefined),
)

// Requests waiting for a person are answered here too, as in their notices.
const prompts = computed(() => automation.summary.value?.prompts ?? [])
const promptTitle = usePromptTitle()
const promptItems = (prompt: AutomationPrompt): DropdownMenuItem[] => [
  { type: 'label', label: t('automation.prompt.trustDescription') },
  ...promptAnswers(prompt, true).map(({ label, value }) => ({
    label,
    onSelect: () => answerPrompt(prompt, value),
  })),
]
const when = (time: number) => d(time, { dateStyle: 'medium', timeStyle: 'short' })
</script>

<template>
  <FeaturePage
    v-if="focus && activeTerminal"
    ref="frame"
    :title="activeTerminal.window"
    :back="session?.name ?? ''"
    @back="terminal = undefined"
  >
    <AutomationTerminalCard v-if="session" :session="session" :terminal="activeTerminal" detail />
  </FeaturePage>
  <FeaturePage
    v-else-if="focus"
    ref="frame"
    :title="session?.name ?? ''"
    :back="t('automation.sessions')"
    @back="showSession()"
  >
    <template #tools>
      <UButton
        v-if="session && !session.ended"
        icon="i-lucide-plus"
        color="neutral"
        variant="ghost"
        size="sm"
        :label="t('automation.terminalAdd')"
        :disabled="!workspace.resourcesLoaded"
        @click="granting = true"
      />
    </template>
    <template v-if="session">
      <AutomationSessionCard :session="session" detail />
      <section v-if="authorized.length" class="automation-group">
        <h2 class="automation-group-title">{{ t('automation.terminalsAuthorized') }}</h2>
        <div class="automation-cards">
          <AutomationTerminalCard
            v-for="item in authorized"
            :key="`${item.sourceId}/${item.windowId}`"
            :session="session"
            :terminal="item"
            @open="terminal = item"
          />
        </div>
      </section>
      <section v-if="visited.length" class="automation-group automation-history">
        <h2 class="automation-group-title">{{ t('automation.terminalsVisited') }}</h2>
        <div class="automation-cards">
          <AutomationTerminalCard
            v-for="item in visited"
            :key="`${item.sourceId}/${item.windowId}`"
            :session="session"
            :terminal="item"
            @open="terminal = item"
          />
        </div>
      </section>
      <!-- What happened on a terminal is on its card; the session's own timeline keeps the rest. -->
      <div v-if="sessionDots.length" class="automation-timeline-frame">
        <AutomationTimeline :dots="sessionDots" />
      </div>
      <AutomationGrantDialog v-if="granting" :session="session" @close="granting = false" />
    </template>
  </FeaturePage>
  <FeaturePage v-else ref="frame" :title="t('automation.sessions')">
    <ol v-if="prompts.length" class="feature-list" :aria-label="t('automation.requests')">
      <li v-for="prompt in prompts" :key="prompt.id" class="feature-row highlighted">
        <div class="feature-row-line">
          <time class="feature-row-time">{{ when(prompt.askedAt) }}</time
          ><span aria-hidden="true">·</span
          ><PlaceLink
            v-bind="place({ sourceId: prompt.origin.sourceId, windowId: prompt.origin.windowId })"
          />
        </div>
        <p class="automation-request">{{ promptTitle(prompt) }}</p>
        <div class="automation-answers">
          <UButton
            v-for="choice in promptAnswers(prompt, false)"
            :key="choice.value"
            color="neutral"
            variant="outline"
            size="xs"
            :label="choice.label"
            @click="answerPrompt(prompt, choice.value)"
          />
          <UDropdownMenu :items="promptItems(prompt)" :content="{ align: 'start' }"
            ><UButton
              color="neutral"
              variant="outline"
              size="xs"
              trailing-icon="i-lucide-chevron-down"
              :label="t('automation.prompt.more')"
          /></UDropdownMenu>
        </div>
      </li>
    </ol>
    <!-- Nothing to show and nothing waiting: the page says so, rather than an empty sheet. -->
    <FeatureEmpty
      v-if="result && !prompts.length && !sessions.length"
      icon="i-lucide-bot"
      :title="t('automation.emptyTitle')"
      :description="t('automation.emptyDescription')"
    />
    <section v-if="running.length" class="automation-group" :aria-label="t('automation.running')">
      <h2 class="automation-group-title">{{ t('automation.running') }}</h2>
      <div class="automation-cards">
        <AutomationSessionCard v-for="item in running" :key="item.id" :session="item" />
      </div>
    </section>
    <!-- What ran is history: below a rule that sets it apart from what runs now, and a page at a
         time, while every session that runs stays in view above. -->
    <section
      v-if="ended.length"
      class="automation-group automation-history"
      :aria-label="t('automation.history')"
    >
      <h2 class="automation-group-title">{{ t('automation.history') }}</h2>
      <div class="automation-cards">
        <AutomationSessionCard v-for="item in ended" :key="item.id" :session="item" />
      </div>
      <FeaturePager
        v-model:page="page"
        v-model:size="size"
        :total="total"
        :compact="touch"
        :size-label="t('automation.pageSize')"
      />
    </section>
  </FeaturePage>
</template>

<style scoped>
/* Session cards fill the page's column, as many across as fit, each at least a phone's width. */
/* Two groups, top to bottom: what runs now, then what ran. The title is its own line, a fixed
   eight above its cards; groups keep the same distance from whatever precedes them. Cards share
   equal columns, as many across as the window holds, each group as tall as its tallest card. */
.automation-group {
  padding: 0 var(--feature-page-gutter) 20px;
}
.automation-group:first-child {
  padding-top: 4px;
}
.automation-group-title {
  margin: 0 0 8px;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
  font-weight: 500;
}
.automation-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
  align-items: stretch;
  gap: 12px;
}
/* History is told apart by space and a hairline that fades at both ends, not a rule across the
   page at full strength: the split reads, nothing shouts. */
.automation-history {
  margin-top: 4px;
  padding-top: 20px;
  border-top: 1px solid transparent;
  background: linear-gradient(color-mix(in oklab, var(--ui-border) 55%, transparent), transparent)
    top / 100% 1px no-repeat;
}
.automation-timeline-frame {
  padding: 8px var(--feature-page-gutter) 16px calc(var(--feature-page-gutter) + 3px);
  border-top: 1px solid var(--ui-border);
}
.automation-request {
  margin: 0;
  padding-inline: var(--asset-row-pad);
  font-size: var(--text-xs);
}
.automation-answers {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-inline: var(--asset-row-pad);
}
</style>
