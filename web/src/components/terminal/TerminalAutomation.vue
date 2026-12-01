<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { keepWindow, useAutomation } from '../../composables/workspace/automation'
import { useShellStore } from '../../stores/shell'
import HeaderChip from '../canvas/HeaderChip.vue'
import PlaceLink from '../PlaceLink.vue'

// What automation does to a terminal, in its header. Every viewer sees a takeover, with 收回, and a
// window people keep to themselves, with 结束, whatever their Features: a chip among the header's
// chips. With Automation on, the terminal that started a session also names it, beside its title.
const props = defineProps<{
  sourceId: string
  windowId: string
  place: 'origin' | 'chip'
  /** A touch header: the chip shows its icon alone. */
  compact?: boolean
}>()
const { t } = useI18n()
const automation = useAutomation()
const shell = useShellStore()
const window = computed(() => ({ sourceId: props.sourceId, windowId: props.windowId }))
const chip = computed(() => {
  const takeover = automation.takeover(props.sourceId, props.windowId)
  if (takeover)
    return {
      color: 'warning' as const,
      icon: 'i-lucide-hand',
      label: t('automation.takenBy', { name: takeover.name }),
      action: { label: t('automation.takeBack'), onSelect: () => keepWindow(window.value, true) },
    }
  if (automation.exclusive(props.sourceId, props.windowId))
    return {
      color: 'neutral' as const,
      icon: 'i-lucide-lock',
      label: t('automation.exclusive'),
      action: {
        label: t('automation.exclusiveEnd'),
        onSelect: () => keepWindow(window.value, false),
      },
    }
  return undefined
})
// Each pane starts at most one session; with Automation on, the card names them, links to them.
const origins = computed(() =>
  automation.enabled.value
    ? automation.startedIn(props.sourceId, props.windowId).map((session) => ({
        id: session.id,
        icon: 'i-lucide-bot',
        label: session.name,
        go: () => (shell.featurePage = { feature: 'automation', focus: session.id }),
      }))
    : [],
)
</script>

<template>
  <template v-if="place === 'origin'">
    <PlaceLink
      v-for="{ id, ...origin } in origins"
      :key="id"
      class="terminal-automation-origin"
      v-bind="origin"
    />
  </template>
  <HeaderChip v-else-if="chip" v-bind="chip" :compact="compact" />
</template>

<style scoped>
.terminal-automation-origin {
  flex: 0 1 auto;
  max-width: 30%;
}
</style>
