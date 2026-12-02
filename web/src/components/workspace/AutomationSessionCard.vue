<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  automationTrusts,
  type AutomationSessionView,
  type AutomationTrust,
} from '../../../../shared/automation'
import type { ProgramStatus } from '../../../../shared/status'
import {
  endSession,
  keepWindow,
  revokeGrant,
  setSessionTrust,
  showSession,
  takeBackAll,
  useAutomation,
  useAutomationPlace,
} from '../../composables/workspace/automation'
import { statusColor, statusLabel } from '../../utils/status'
import PlaceLink from '../PlaceLink.vue'
import SegmentedControl from '../SegmentedControl.vue'
import AutomationTimeline from './AutomationTimeline.vue'

// One session as a card: its dot (at work, idle, or ended), name and id, where and when it began,
// what it holds and did lately, its newest rows, and what a person does to it: its trust, 收回 of
// everything it holds, its end. On the page's list the whole card leads to the session; on the
// session's own page it heads it, with each terminal it holds or may use and its timeline below.
const props = defineProps<{ session: AutomationSessionView; detail?: boolean }>()
const { t, d } = useI18n()
const automation = useAutomation()
const place = useAutomationPlace()

const ended = computed(() => props.session.ended)
const status = computed<ProgramStatus>(() => {
  if (ended.value) return 'unknown'
  const state = automation.sessions.value.find((item) => item.id === props.session.id)?.state
  return state === 'active' ? 'working' : 'idle'
})
const time = (value: number) => d(value, { dateStyle: 'medium', timeStyle: 'short' })
/**
 * What the session did lately: what it holds, then reads and writes in the last hour. A session
 * that did nothing lately has nothing here, not a line saying so.
 */
const activity = computed(() => {
  const { session } = props
  if (session.ended) return []
  return [
    session.takeovers.length && t('automation.holdingCount', session.takeovers.length),
    session.recent.reads && t('automation.recentReads', session.recent.reads),
    session.recent.writes && t('automation.writes', session.recent.writes),
  ].filter((part): part is string => !!part)
})
/** When it was last at work; a session that ended says when, and why. */
const moment = computed(() => {
  const { session } = props
  if (session.ended)
    return [
      t('automation.endedAt', { time: time(session.ended.at) }),
      t(`automation.endReason.${session.ended.reason}`),
    ]
  return [t('automation.activeAt', { time: time(session.activeAt) })]
})
const trusts = computed(() =>
  automationTrusts.map((value) => ({ value, label: t(`automation.trust.${value}`) })),
)
const setTrust = (trust: AutomationTrust) => void setSessionTrust(props.session.id, trust)
const origin = computed(() =>
  place({ sourceId: props.session.sourceId, windowId: props.session.windowId }),
)
</script>

<template>
  <article
    class="automation-card"
    :class="{ ended, detail }"
    :data-session="session.id"
    :aria-label="session.name"
  >
    <header class="automation-card-head">
      <i
        class="program-dot"
        :style="{ '--program-color': statusColor(status) }"
        :title="ended ? t('automation.ended') : statusLabel(status)"
      />
      <button
        v-if="!detail"
        type="button"
        class="automation-card-name automation-card-open"
        @click="showSession(session.id)"
      >
        {{ session.name }}
      </button>
      <span v-else class="automation-card-name">{{ session.name }}</span>
      <code class="automation-card-id">{{ session.id }}</code>
    </header>
    <p class="automation-card-line">
      <PlaceLink v-bind="origin" /><span aria-hidden="true">·</span
      ><time>{{ time(session.createdAt) }}</time>
    </p>
    <p v-if="activity.length" class="automation-card-line automation-card-activity">
      <template v-for="(part, index) in activity" :key="index"
        ><span v-if="index" aria-hidden="true">·</span><span>{{ part }}</span></template
      >
    </p>
    <p class="automation-card-line automation-card-moment">
      <template v-for="(part, index) in moment" :key="index"
        ><span v-if="index" aria-hidden="true">·</span><span>{{ part }}</span></template
      >
    </p>
    <ul
      v-if="detail && (session.takeovers.length || session.grants.length)"
      class="automation-holds"
    >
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
    <AutomationTimeline v-if="!detail && session.log.length" :rows="session.log" compact />
    <footer v-if="!ended" class="automation-card-actions">
      <SegmentedControl
        :model-value="session.trust"
        :items="trusts"
        :label="t('automation.trustOf', { name: session.name })"
        @update:model-value="setTrust"
      />
      <UButton
        v-if="session.takeovers.length"
        color="neutral"
        variant="outline"
        size="xs"
        icon="i-lucide-hand"
        :label="t('automation.takeBackAll')"
        @click="takeBackAll(session)"
      />
      <UButton
        color="error"
        variant="ghost"
        size="xs"
        icon="i-lucide-circle-stop"
        :label="t('automation.end')"
        @click="endSession(session.id)"
      />
    </footer>
  </article>
</template>

<style scoped>
/* A card of the page's surfaces: an edge, the elevated ground, the app's radius. The whole card is
   the way to its session (the name's button reaches over it); its controls sit above that. */
.automation-card {
  position: relative;
  display: grid;
  gap: 8px;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-elevated);
}
.automation-card:not(.detail):hover {
  border-color: var(--ui-border-accented);
}
.automation-card.ended {
  background: transparent;
}
.automation-card.detail {
  border: 0;
  border-radius: 0;
  padding: 4px var(--feature-page-gutter) 12px;
  background: transparent;
}
.automation-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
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
.ended .automation-card-name {
  color: var(--ui-text-muted);
}
.automation-card-open::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
}
.automation-card-open:focus-visible {
  outline: none;
}
.automation-card-open:focus-visible::after {
  outline: 2px solid var(--ui-primary);
  outline-offset: -1px;
  border-radius: calc(var(--ui-radius) * 2);
}
.automation-card-id {
  flex: none;
  margin-inline-start: auto;
  color: var(--ui-text-dimmed);
  font-family: var(--content-font-family);
  font-size: var(--text-xs);
  user-select: all;
}
.automation-card-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 6px;
  min-width: 0;
  margin: 0;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
/* The card's own structure, top to bottom: who it is, where it began, what it did lately, when it
   was last at work (or ended, and why), its latest rows, its controls. Numbers line up in a column. */
.automation-card-activity {
  color: var(--ui-text-toned);
  font-variant-numeric: tabular-nums;
}
.automation-card-moment {
  font-variant-numeric: tabular-nums;
}
.automation-holds {
  display: grid;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.automation-holds > li {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: 24px;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.automation-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
/* What a card leads to lies under its controls and links, which act on their own. */
.automation-card :is(.automation-card-actions, .place-link-action, .automation-card-id) {
  position: relative;
  z-index: 1;
}
.automation-card-actions > :last-child {
  margin-inline-start: auto;
}
</style>
