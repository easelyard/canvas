<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import SegmentedControl from '../SegmentedControl.vue'
import type { AutomationSessionView } from '../../../../shared/automation'
import type { AutomationObject } from '../../utils/automation/automation-objects'
import {
  levels,
  objectIcons,
  saveLevel,
  selectedLevel,
} from '../../composables/automation/object-access'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { useAutomationPlace } from '../../composables/automation/automation'
import { useTimeFormat } from '../../composables/time-format'
import { notify } from '../../composables/notify'
import FeatureCard from '../feature/FeatureCard.vue'
import PlaceLink from '../PlaceLink.vue'
import AutomationBanner from './AutomationBanner.vue'
import AutomationPermissions from './AutomationPermissions.vue'

const props = defineProps<{
  session: AutomationSessionView
  item: AutomationObject
  detail?: boolean
}>()
const emit = defineEmits<{ open: [] }>()
const { t } = useI18n()
const scene = useCanvasScene()
const format = useTimeFormat()
const place = useAutomationPlace()
const changing = ref(false)
const permissionsOpen = ref(false)
const label = computed(() => {
  const { id, kind, name, terminal } = props.item
  if (terminal) return place(terminal)
  let go
  if (kind === 'canvas' && scene.workspace.canvases.some((c) => c.id === id))
    go = () => scene.visit(id)
  if (kind === 'note' && scene.view.features.includes('notes') && scene.workspace.noteById(id))
    go = () => scene.route.feature('notes', id)
  if (kind === 'asset' && scene.view.features.includes('assets'))
    go = () => scene.reveal.openAssetPage(id)
  return { label: name, icon: objectIcons[kind], go }
})
const editable = computed(
  () =>
    !props.session.ended && (!props.item.terminal || !!scene.workspace.terminalFor(props.item.id)),
)
const level = computed(() => selectedLevel(props.session, props.item))
const choices = computed(() => [
  ...levels(props.session, props.item.kind),
  ...(level.value === 'custom'
    ? [{ value: 'custom', label: t('automation.customAccess'), disabled: true }]
    : []),
])
const summary = computed(() => {
  const { terminal, lastAt } = props.item
  return [
    terminal?.reads && t('automation.reads', terminal.reads),
    terminal?.writes && t('automation.writes', terminal.writes),
    lastAt && t('automation.terminalLast', { time: format.when(lastAt) }),
  ]
    .filter(Boolean)
    .join(' · ')
})
const held = computed(() => props.item.terminal?.taken || props.item.edit?.active)
const holdHint = computed(() =>
  held.value && (props.item.terminal?.once || props.item.edit?.once)
    ? t('automation.heldOnce')
    : undefined,
)
async function change(value: string) {
  const { session, item } = props
  changing.value = true
  try {
    await saveLevel(session.id, item.kind, item.id, value)
  } catch (error) {
    notify.error(error)
  } finally {
    changing.value = false
  }
}
</script>

<template>
  <FeatureCard
    class="content-start text-xs"
    :detail="detail"
    :inactive="!held && !item.assigned"
    :open-label="t('automation.open') + ' ' + item.name"
    :open-title="holdHint"
    :data-object="item.kind"
    :data-terminal-id="item.terminal?.terminalId"
    @open="emit('open')"
  >
    <header class="flex min-w-0 items-center gap-2" :title="holdHint">
      <PlaceLink class="object-title" v-bind="label" />
      <AutomationBanner
        v-if="held || item.edit?.undo"
        compact
        :terminal="item.terminal"
        :edit="item.edit"
      />
      <span v-else-if="item.terminal?.exclusive" class="ms-auto shrink-0 text-muted">
        {{ t('automation.terminalKept') }}
      </span>
    </header>
    <p v-if="summary" class="truncate text-dimmed tabular-nums">{{ summary }}</p>
    <footer v-if="editable" class="feature-card-control flex">
      <SegmentedControl
        :model-value="level"
        :items="choices"
        :inert="changing || undefined"
        :label="t('automation.terminalAccess')"
        @update:model-value="change"
      />
    </footer>
    <template v-if="detail && editable && (!item.terminal || level !== 'block')">
      <UButton
        color="neutral"
        variant="link"
        class="w-fit p-0"
        size="xs"
        :label="t('automation.morePermissions')"
        trailing-icon="i-lucide-chevron-right"
        @click="permissionsOpen = true"
      />
      <AutomationPermissions
        v-if="permissionsOpen"
        :session="session"
        :item="item"
        @close="permissionsOpen = false"
      />
    </template>
  </FeatureCard>
</template>

<style scoped>
.place-link.object-title {
  color: var(--ui-text);
  font-size: var(--text-sm);
  font-weight: 500;
}
</style>
