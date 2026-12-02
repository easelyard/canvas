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
    <div v-if="sessions.length" class="automation-cards" :aria-label="t('automation.sessions')">
      <AutomationSessionCard v-for="item in sessions" :key="item.id" :session="item" />
    </div>
    <template #footer>
      <FeaturePager
        v-model:page="page"
        v-model:size="size"
        :total="total"
        :compact="touch"
        :size-label="t('automation.pageSize')"
      />
    </template>
  </FeaturePage>
</template>

<style scoped>
/* Session cards fill the page's column, as many across as fit, each at least a phone's width. */
.automation-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
  gap: 12px;
  padding: 8px var(--feature-page-gutter) 12px;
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
