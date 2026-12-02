<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AutomationPrompt } from '../../../../shared/automation'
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
import FeaturePage from '../FeaturePage.vue'
import FeaturePager from '../FeaturePager.vue'
import PlaceLink from '../PlaceLink.vue'
import AutomationSessionCard from './AutomationSessionCard.vue'
import AutomationTimeline from './AutomationTimeline.vue'

// Automation in two levels. The page: requests waiting for a person, then every session as a card,
// those that run first, a page at a time. A session (`focus`): its card, with what it holds and
// may do, then its whole timeline, newest first.
const props = defineProps<{ focus?: string }>()
const { t, d } = useI18n()
const touch = useMobileLayout()
const automation = useAutomation()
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
    v-if="focus"
    ref="frame"
    :title="session?.name ?? ''"
    :back="t('automation.sessions')"
    @back="showSession()"
  >
    <template v-if="session">
      <AutomationSessionCard :session="session" detail />
      <div class="automation-timeline-frame">
        <AutomationTimeline :rows="session.log" />
      </div>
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
/* Two groups, top to bottom: what runs now, then what ran. Cards share equal columns, as many
   across as the window holds at a comfortable width; each group's cards are as tall as its tallest,
   so a row's edges line up. */
.automation-group {
  padding: 4px var(--feature-page-gutter) 8px;
}
.automation-group-title {
  margin: 0;
  padding: 8px var(--asset-row-pad) 6px;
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
/* History is set apart by a rule across the page, then its own ground's cards. */
.automation-history {
  padding-top: 8px;
  border-top: 1px solid var(--ui-border);
}
.automation-history .automation-cards {
  margin-bottom: 8px;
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
