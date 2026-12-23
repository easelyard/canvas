<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import type { AutomationPrompt, AutomationSessionView } from '../../../../shared/automation'
import { useMobileLayout } from '../../composables/mobile-layout'
import { useTimeFormat } from '../../composables/time-format'
import {
  answerPrompt,
  forgetHistory,
  forgetSession,
  promptAnswers,
  useAutomation,
  useAutomationPlace,
  useAutomationSession,
  useAutomationSessions,
  usePromptTitle,
} from '../../composables/workspace/automation'
import {
  useTimelineMode,
  type TimelineMode,
} from '../../composables/workspace/automation-timeline-mode'
import { confirmAction } from '../../composables/workspace/dialogs'
import { useFeatureHeader } from '../../composables/workspace/feature-header'
import { usePageSize } from '../../composables/paged-list'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { rowsOf } from '../../utils/workspace/automation-entries'
import FeatureEmpty from '../FeatureEmpty.vue'
import FeatureFailure from '../FeatureFailure.vue'
import FeatureGroup from '../FeatureGroup.vue'
import FeaturePage from '../FeaturePage.vue'
import FeaturePager from '../FeaturePager.vue'
import FeatureSkeleton from '../FeatureSkeleton.vue'
import PlaceLink from '../PlaceLink.vue'
import SegmentedControl from '../SegmentedControl.vue'
import AutomationPermissions from './AutomationPermissions.vue'
import AutomationGrantDialog from './AutomationGrantDialog.vue'
import AutomationSessionCard from './AutomationSessionCard.vue'
import AutomationObjectCard from './AutomationObjectCard.vue'
import { sessionObjects } from '../../utils/workspace/automation-objects'
import { objectTitle } from '../../composables/workspace/object-access'
import AutomationTimeline from './AutomationTimeline.vue'

// List, session and object share the current page of sessions and its live updates.
const props = defineProps<{ focus?: string; objectId?: string }>()
const { t } = useI18n()
const router = useRouter()
const touch = useMobileLayout()
const format = useTimeFormat()
const automation = useAutomation()
const { workspace, route } = useCanvasScene()
const place = useAutomationPlace()
const frame = ref<InstanceType<typeof FeaturePage>>()

const storedSize = usePageSize('canvas:automation:page-size')
// Changing the page size returns to the first page without a watcher.
const pageState = ref({ size: storedSize.value, page: 1 })
const size = computed({
  get: () => storedSize.value,
  set: (value) => {
    storedSize.value = value
    pageState.value = { size: value, page: 1 }
  },
})
const page = computed({
  get: () => (pageState.value.size === size.value ? pageState.value.page : 1),
  set: (value) => {
    pageState.value = { size: size.value, page: value }
  },
})
const {
  result,
  pending: sessionsPending,
  failure: sessionsFailure,
  refresh: refreshSessions,
} = useAutomationSessions(() => ({ size: size.value, page: page.value }))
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

const {
  result: sessionResult,
  failure: sessionFailure,
  refresh: refreshSession,
} = useAutomationSession(() => props.focus ?? '')
// The card that was opened is already a whole session: its page starts as it, and the read only
// keeps it current. So the title is the session's from the first frame, never the list's.
const session = computed(() => {
  if (!props.focus || sessionResult.value === null) return
  return sessionResult.value ?? sessions.value.find((item) => item.id === props.focus)
})
// A session the page no longer keeps leaves its own page for the list.
watch(sessionResult, (value) => {
  if (props.focus && value === null) route.parent(undefined, true)
})
/** Forgetting history is a person's decision, made once it is confirmed; it cannot be undone. */
async function forget(session: AutomationSessionView) {
  const done = await confirmAction({
    title: t('automation.forgetTitle'),
    description: t('automation.forgetDescription', { name: session.name }),
    button: t('automation.forget'),
    danger: true,
    submit: () => forgetSession(session.id),
  })
  // Its own page has nothing left to stand on: back to the list.
  if (done && session.id === props.focus) route.parent(undefined, true)
}
/** The whole history at once, with the count it is about to lose. */
async function forgetAll() {
  if (!ended.value.length) return
  await confirmAction({
    title: t('automation.forgetAllTitle'),
    description: t('automation.forgetAllDescription', { count: total.value }),
    button: t('automation.forgetAll'),
    danger: true,
    submit: () => forgetHistory(),
  })
}
const objects = computed(() =>
  session.value
    ? sessionObjects(session.value, automation.summary.value?.edits ?? []).map((item) => {
        if (item.kind === 'canvas')
          item.name = workspace.canvases.find((c) => c.id === item.id)?.name || item.name
        if (item.kind === 'note') item.name = workspace.noteById(item.id)?.title || item.name
        if (!item.name) item.name = objectTitle(item.kind)
        return item
      })
    : [],
)
const selectedObject = computed(() => objects.value.find((item) => item.id === props.objectId))
watch([() => props.objectId, selectedObject, sessionResult], ([id, item, result]) => {
  if (id && result && !item) route.parent(props.focus, true)
})
// The open dialog belongs to the navigation that opened it and closes when the session ends.
const dialog = ref<{ kind: 'defaults' | 'grant'; navigation: object }>()
const dialogOpen = (kind: 'defaults' | 'grant') =>
  dialog.value?.kind === kind &&
  dialog.value.navigation === router.currentRoute.value &&
  !!session.value &&
  !session.value.ended
const defaultsOpen = computed(() => dialogOpen('defaults'))
const grantingOpen = computed(() => dialogOpen('grant'))
function openDialog(kind: 'defaults' | 'grant') {
  dialog.value = { kind, navigation: router.currentRoute.value }
}
/** The one prompt whose menu is open, by the prompt it belongs to. */
const promptOpenId = ref<string>()
const mode = useTimelineMode()
const modes = computed<{ value: TimelineMode; label: string }[]>(() => [
  { value: 'time', label: t('automation.timelineTime') },
  { value: 'raw', label: t('automation.timelineRaw') },
])

const dots = computed(() => {
  const item = selectedObject.value
  const timeline = session.value?.timeline ?? []
  if (!item) return timeline
  return timeline
    .map((dot) => ({ ...dot, rows: rowsOf(dot.rows, item.terminal, item.id) }))
    .filter((dot) => dot.rows.length)
})

// Requests waiting for a person are answered here too, as in their notices.
const prompts = computed(() => automation.summary.value?.prompts ?? [])
const promptTitle = usePromptTitle()
const promptItems = (prompt: AutomationPrompt): DropdownMenuItem[] => [
  { type: 'label', label: t('automation.prompt.presetDescription') },
  ...promptAnswers(prompt, true).map(({ label, value }) => ({
    label,
    onSelect: () => answerPrompt(prompt, value),
  })),
]
useFeatureHeader(() => {
  if (props.focus && selectedObject.value)
    return {
      title: selectedObject.value.name,
      hideCounts: true,
      back: {
        label: session.value?.name || t('automation.viewSessions'),
        onClick: () => route.parent(props.focus),
      },
    }
  if (props.focus)
    return {
      title: session.value?.name || t('automation.viewSessions'),
      hideCounts: true,
      back: {
        label: t('automation.viewSessions'),
        onClick: () => route.parent(),
      },
      ...(session.value && !session.value.ended
        ? {
            primary: {
              kind: 'button' as const,
              icon: 'i-lucide-plus',
              label: t('automation.grantDialog.title'),
              onClick: () => openDialog('grant'),
            },
          }
        : {}),
    }
  return undefined
})
</script>

<template>
  <FeaturePage v-if="focus" :key="selectedObject?.id" ref="frame">
    <template #status>
      <FeatureFailure
        v-if="sessionFailure && session"
        compact
        :error="sessionFailure"
        @retry="refreshSession"
      />
    </template>
    <FeatureSkeleton v-if="!session && !sessionFailure" variant="card" :rows="1" />
    <FeatureFailure
      v-else-if="!session && sessionFailure"
      :error="sessionFailure"
      @retry="refreshSession"
    />
    <template v-else-if="session">
      <AutomationObjectCard
        v-if="selectedObject"
        :session="session"
        :item="selectedObject"
        detail
      />
      <template v-else>
        <AutomationSessionCard :session="session" detail @remove="session && forget(session)" />
        <FeatureGroup
          rule
          :title="t('automation.objects') + ' · ' + objects.length"
          :empty="objects.length ? undefined : t('automation.emptyRules')"
        >
          <template v-if="!session.ended" #actions>
            <UButton
              size="xs"
              variant="ghost"
              color="neutral"
              class="ms-auto"
              icon="i-lucide-sliders-horizontal"
              :label="t('automation.defaults')"
              @click="openDialog('defaults')"
            />
          </template>
          <div class="automation-cards">
            <AutomationObjectCard
              v-for="item in objects"
              :key="item.id"
              :session="session"
              :item="item"
              @open="route.feature('automation', focus, item.id)"
            />
          </div>
        </FeatureGroup>
        <AutomationPermissions v-if="defaultsOpen" :session="session" @close="dialog = undefined" />
        <AutomationGrantDialog
          v-if="grantingOpen"
          :key="session.preset"
          :session="session"
          @close="dialog = undefined"
        />
      </template>
      <FeatureGroup
        :title="t('automation.timeline') + ' · ' + dots.length"
        rule
        :empty="dots.length ? undefined : t('automation.noEvents')"
      >
        <template v-if="dots.length" #actions>
          <SegmentedControl
            v-model="mode"
            class="ms-auto"
            :items="modes"
            :label="t('automation.timeline')"
          />
        </template>
        <AutomationTimeline :dots="dots" :mode="mode" />
      </FeatureGroup>
    </template>
  </FeaturePage>
  <FeaturePage v-else ref="frame">
    <template #status>
      <FeatureFailure
        v-if="sessionsFailure && result"
        compact
        :error="sessionsFailure"
        @retry="refreshSessions"
      />
    </template>
    <FeatureSkeleton v-if="!result && !sessionsFailure" variant="card" :rows="2" />
    <FeatureFailure
      v-else-if="!result && sessionsFailure"
      :error="sessionsFailure"
      @retry="refreshSessions"
    />
    <template v-else-if="result">
      <ol v-if="prompts.length" class="feature-list" :aria-label="t('automation.requests')">
        <li v-for="prompt in prompts" :key="prompt.id" class="feature-row highlighted">
          <div class="feature-row-line">
            <time class="feature-row-time">{{ format.when(prompt.askedAt) }}</time>
            <span aria-hidden="true">·</span>
            <PlaceLink v-bind="place(prompt.origin)" />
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
            <UDropdownMenu
              v-if="!prompt.operation"
              :open="promptOpenId === prompt.id"
              :items="promptItems(prompt)"
              :content="{ align: 'start' }"
              @update:open="(open: boolean) => (promptOpenId = open ? prompt.id : undefined)"
            >
              <UButton
                :active="promptOpenId === prompt.id"
                color="neutral"
                variant="outline"
                size="xs"
                trailing-icon="i-lucide-chevron-down"
                :label="t('automation.prompt.more')"
              />
            </UDropdownMenu>
          </div>
        </li>
      </ol>
      <!-- Nothing to show and nothing waiting: the page says so, rather than an empty sheet. -->
      <FeatureEmpty
        v-if="!prompts.length && !sessions.length"
        icon="i-lucide-bot"
        :title="t('automation.emptyTitle')"
        :description="t('automation.emptyDescription')"
      />
      <!-- What runs leads; with nothing running the group still says so, so the history below it
           is told apart without a rule standing alone. -->
      <FeatureGroup
        v-if="sessions.length"
        :title="t('automation.running')"
        :empty="running.length ? undefined : t('automation.runningEmpty')"
      >
        <div class="automation-cards">
          <AutomationSessionCard v-for="item in running" :key="item.id" :session="item" />
        </div>
      </FeatureGroup>
      <!-- What ran is history: below a rule that sets it apart from what runs now, and a page at a
           time, while every session that runs stays in view above. -->
      <FeatureGroup v-if="ended.length" :title="t('automation.history')" rule>
        <template #actions>
          <UButton
            color="error"
            variant="ghost"
            size="xs"
            icon="i-lucide-trash-2"
            :label="t('automation.forgetAll')"
            @click="forgetAll"
          />
        </template>
        <div class="automation-cards">
          <AutomationSessionCard
            v-for="item in ended"
            :key="item.id"
            :session="item"
            @remove="forget(item)"
          />
        </div>
      </FeatureGroup>
    </template>
    <template #footer>
      <FeaturePager
        v-model:page="page"
        v-model:size="size"
        :total="total"
        :compact="touch"
        :busy="sessionsPending"
        :size-label="t('automation.pageSize')"
      />
    </template>
  </FeaturePage>
</template>

<style>
.automation-card {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.5rem;
  min-width: 0;
  padding: 0.75rem;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-elevated);
}
.automation-card:not(.detail):hover {
  border-color: var(--ui-border-accented);
}
.automation-card.inactive {
  background: transparent;
}
.automation-card.detail {
  border: 0;
  border-radius: 0;
  padding: 0 var(--feature-page-gutter) 0.75rem;
  background: transparent;
}
.automation-card > header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
}
/* The card opens its details. Links and controls keep their own actions. */
.automation-card-open {
  position: absolute;
  z-index: 1;
  inset: 0;
  border-radius: inherit;
  cursor: pointer;
}
.automation-card-open:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: -1px;
}
.automation-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.automation-card
  :is(.automation-card-actions, .automation-card-remove, .place-link-action, .copy-id) {
  position: relative;
  z-index: 2;
}

/* Session cards fill the page's column, as many across as fit, each at least a phone's width. */
.automation-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
  align-items: stretch;
  gap: 0.75rem;
}
.automation-request {
  margin: 0;
  padding-inline: var(--asset-row-pad);
  font-size: var(--text-xs);
}
.automation-answers {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding-inline: var(--asset-row-pad);
}
</style>
