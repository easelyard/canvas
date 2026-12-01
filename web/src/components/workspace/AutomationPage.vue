<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import USeparator from '@nuxt/ui/components/Separator.vue'
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  automationTrusts,
  type AutomationEventRow,
  type AutomationLogTarget,
  type AutomationLogRow,
  type AutomationPrompt,
  type AutomationSessionView,
  type AutomationTrust,
  type AutomationWindow,
} from '../../../../shared/automation'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { useMobileLayout } from '../../composables/mobile-layout'
import {
  answerPrompt,
  endSession,
  keepWindow,
  promptAnswers,
  revokeGrant,
  setSessionTrust,
  useAutomation,
  useAutomationSessions,
  useAutomationView,
  usePromptTitle,
} from '../../composables/workspace/automation'
import { usePageSize } from '../../composables/paged-list'
import { pageSizes } from '../../../../shared/paging'
import { useWindowPlace } from '../../composables/workspace/window-place'
import { settingsField, settingsSeparator } from '../../utils/settings/settings-field'
import FeaturePage from '../FeaturePage.vue'
import FeaturePager from '../FeaturePager.vue'
import PlaceLink from '../PlaceLink.vue'
import SegmentedControl from '../SegmentedControl.vue'

// Every automation session with its trust, what it may do to which terminal and what it holds, then
// what the sessions did: the Assets page's frame and rows, newest first.
const props = defineProps<{ focus?: string }>()
const { t, d } = useI18n()
const touch = useMobileLayout()
const scene = useCanvasScene()
const automation = useAutomation()
const view = useAutomationView()
const windowPlace = useWindowPlace()
const frame = ref<InstanceType<typeof FeaturePage>>()

const page = ref(1)
const size = usePageSize('canvas:automation:page-size')
// A focus asks once for the page that holds its session, then the list pages freely.
const seeking = ref(props.focus)
const highlighted = ref(props.focus)
watch(
  () => props.focus,
  (id) => (seeking.value = highlighted.value = id),
)
watch(size, () => (page.value = 1))
const { result } = useAutomationSessions(() => ({
  size: size.value,
  page: page.value,
  ...(seeking.value ? { focus: seeking.value } : {}),
}))
const sessions = computed(() => result.value?.items ?? [])
const total = computed(() => result.value?.total ?? 0)
watch(
  result,
  async (value) => {
    if (!value) return
    page.value = value.page
    const id = seeking.value
    if (!id) return
    seeking.value = undefined
    await nextTick()
    frame.value?.scroller
      ?.querySelector(`[data-session="${id}"]`)
      ?.scrollIntoView({ block: 'center' })
  },
  { flush: 'post' },
)
watch(page, () => frame.value?.scroller?.scrollTo({ top: 0 }))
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
const log = computed(() => view.value?.log ?? [])

/** A window as lists name it: by its names now, a link while it is open; else as it was. */
function place(window: AutomationWindow | AutomationLogTarget) {
  const now = windowPlace(window.sourceId, window.windowId)
  if (now.kind === 'terminal')
    return {
      icon: 'i-lucide-square-terminal',
      label: `${now.name} › ${now.window}`,
      go: () => scene.reveal.goToWindow({ sourceId: now.sourceId, windowId: now.windowId }),
    }
  const known = 'connection' in window ? `${window.connection} › ${window.window}` : undefined
  return {
    icon: now.kind === 'removed' ? 'i-lucide-unplug' : 'i-lucide-server',
    label: known ?? (now.kind === 'removed' ? t('assets.removed') : now.name),
  }
}
/** Where a session started: its terminal, else its connection alone. */
function origin(session: AutomationSessionView) {
  return session.windowId
    ? place({ sourceId: session.sourceId, windowId: session.windowId })
    : place({ sourceId: session.sourceId, windowId: '' })
}
const trusts = computed(() =>
  automationTrusts.map((value) => ({ value, label: t(`automation.trust.${value}`) })),
)
const actions = (session: AutomationSessionView): DropdownMenuItem[][] => [
  [
    {
      label: t('automation.end'),
      icon: 'i-lucide-circle-stop',
      color: 'error',
      onSelect: () => void endSession(session.id),
    },
  ],
]
const when = (time: number) => d(time, { dateStyle: 'medium', timeStyle: 'short' })
/** A row's span: one time when it is one moment, else from its first to its last. */
function span(row: AutomationLogRow) {
  if (row.to - row.from < 60_000) return when(row.from)
  return `${when(row.from)} – ${d(row.to, { timeStyle: 'short' })}`
}
/** A session named in the log, a link to it while it lasts. */
function actor(row: AutomationLogRow) {
  return {
    icon: 'i-lucide-bot',
    label: row.name,
    go: row.live ? () => (seeking.value = highlighted.value = row.sessionId) : undefined,
  }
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
const setTrust = (session: AutomationSessionView, trust: AutomationTrust) =>
  void setSessionTrust(session.id, trust)
</script>

<template>
  <FeaturePage ref="frame" :title="t('automation.sessions')">
    <ol v-if="prompts.length" class="feature-list" :aria-label="t('automation.requests')">
      <li v-for="prompt in prompts" :key="prompt.id" class="feature-row highlighted">
        <div class="feature-row-line">
          <time class="feature-row-time">{{ when(prompt.askedAt) }}</time
          ><span aria-hidden="true">·</span
          ><PlaceLink
            :icon="prompt.access === 'take' ? 'i-lucide-hand' : 'i-lucide-bot'"
            :label="t('automation.requests')"
          />
        </div>
        <p class="automation-event">{{ promptTitle(prompt) }}</p>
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
    <ol v-if="sessions.length" class="feature-list" :aria-label="t('automation.sessions')">
      <li
        v-for="session in sessions"
        :key="session.id"
        :data-session="session.id"
        class="feature-row"
        :class="{ highlighted: highlighted === session.id }"
      >
        <div class="feature-row-line">
          <time class="feature-row-time">{{ when(session.createdAt) }}</time
          ><span aria-hidden="true">·</span><PlaceLink v-bind="origin(session)" />
          <UDropdownMenu :items="actions(session)" :content="{ align: 'end' }"
            ><UButton
              class="feature-row-menu"
              icon="i-lucide-ellipsis"
              color="neutral"
              variant="ghost"
              :size="touch ? 'md' : 'xs'"
              :aria-label="t('common.more')"
              :title="t('common.more')"
          /></UDropdownMenu>
        </div>
        <UFormField
          class="automation-session"
          :label="session.name"
          orientation="horizontal"
          :ui="settingsField"
        >
          <SegmentedControl
            :model-value="session.trust"
            :items="trusts"
            :label="t('automation.trustOf', { name: session.name })"
            @update:model-value="(trust) => setTrust(session, trust)"
          />
        </UFormField>
        <ul v-if="session.takeovers.length || session.grants.length" class="automation-holds">
          <li v-for="item in session.takeovers" :key="`take:${item.sourceId}/${item.windowId}`">
            <UIcon name="i-lucide-hand" class="size-3.5 shrink-0 text-warning" /><span>{{
              t('automation.holding')
            }}</span
            ><PlaceLink v-bind="place(item)" /><UButton
              color="neutral"
              variant="link"
              size="xs"
              :label="t('automation.takeBack')"
              @click="keepWindow(item, true)"
            />
          </li>
          <li
            v-for="grant in session.grants"
            :key="`${grant.access}:${grant.sourceId}/${grant.windowId}`"
          >
            <UIcon
              :name="grant.access === 'take' ? 'i-lucide-pencil' : 'i-lucide-eye'"
              class="size-3.5 shrink-0"
            /><span>{{ t(`automation.grant.${grant.access}`) }}</span
            ><PlaceLink v-bind="place(grant)" /><UButton
              color="neutral"
              variant="ghost"
              size="xs"
              icon="i-lucide-x"
              :aria-label="t('automation.revoke')"
              :title="t('automation.revoke')"
              @click="revokeGrant(session.id, grant)"
            />
          </li>
        </ul>
      </li>
    </ol>
    <template v-if="log.length || view?.dropped">
      <USeparator
        :label="t('automation.activity')"
        :ui="{ ...settingsSeparator, root: 'automation-separator' }"
      />
      <ol class="feature-list" :aria-label="t('automation.activity')">
        <li v-for="row in log" :key="row.id" class="feature-row">
          <div class="feature-row-line">
            <time class="feature-row-time">{{ span(row) }}</time
            ><span aria-hidden="true">·</span><PlaceLink v-bind="actor(row)" />
          </div>
          <ul v-if="row.kind === 'activity'" class="automation-holds">
            <li v-for="item in row.terminals" :key="`${item.sourceId}/${item.windowId}`">
              <PlaceLink v-bind="place(item)" /><span class="automation-counts">{{
                [
                  item.reads && t('automation.reads', item.reads),
                  item.writes && t('automation.writes', item.writes),
                ]
                  .filter(Boolean)
                  .join(' · ')
              }}</span>
            </li>
          </ul>
          <p v-else class="automation-event">
            <span>{{ eventText(row) }}</span
            ><PlaceLink v-if="row.target" v-bind="place(row.target)" /><span
              v-if="row.count > 1"
              class="automation-counts"
              >{{ t('automation.times', row.count) }}</span
            >
          </p>
        </li>
      </ol>
      <p v-if="view?.dropped" class="automation-dropped">
        {{ t('automation.dropped', view.dropped) }}
      </p>
    </template>
    <template v-if="total > pageSizes[0]" #footer>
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
/* A session's name and trust are one settings row, at the names' column. */
.automation-session {
  padding-inline: var(--asset-row-pad);
}
/* What a session holds or may do, and what it did: one line each, the names' size, muted. */
.automation-holds {
  display: grid;
  gap: 2px;
  margin: 0;
  padding: 0 var(--asset-row-pad);
  list-style: none;
}
.automation-holds > li,
.automation-event {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: 24px;
  margin: 0;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.automation-event {
  padding-inline: var(--asset-row-pad);
  color: var(--ui-text);
}
.automation-answers {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-inline: var(--asset-row-pad);
}
.automation-counts {
  flex: none;
  color: var(--ui-text-dimmed);
  font-variant-numeric: tabular-nums;
}
:deep(.automation-separator) {
  padding: 12px var(--feature-page-gutter) 4px;
}
.automation-dropped {
  margin: 0;
  padding: 8px var(--feature-page-gutter);
  color: var(--ui-text-dimmed);
  font-size: var(--text-xs);
}
</style>
