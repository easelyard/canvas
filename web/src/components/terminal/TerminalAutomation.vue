<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UBadge from '@nuxt/ui/components/Badge.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UFieldGroup from '@nuxt/ui/components/FieldGroup.vue'
import { vCardControl } from '../../composables/canvas/card-control'
import { keepWindow, useAutomation } from '../../composables/workspace/automation'
import { useShellStore } from '../../stores/shell'
import PlaceLink from '../PlaceLink.vue'

// What automation does to a terminal, in its header. Every viewer sees a takeover, with 收回, and a
// window people keep to themselves, with 结束, whatever their Features; with Automation on, the
// terminal that started sessions also names them.
const props = defineProps<{ sourceId: string; windowId: string }>()
const { t } = useI18n()
const automation = useAutomation()
const shell = useShellStore()
const window = computed(() => ({ sourceId: props.sourceId, windowId: props.windowId }))
const takeover = computed(() => automation.takeover(props.sourceId, props.windowId))
const exclusive = computed(() => automation.exclusive(props.sourceId, props.windowId))
const started = computed(() =>
  automation.enabled.value ? automation.startedIn(props.sourceId, props.windowId) : [],
)
const origin = computed(() => {
  const [first, ...rest] = started.value
  return (
    first && {
      icon: 'i-lucide-bot',
      label: rest.length
        ? t('automation.startedMany', { name: first.name, count: rest.length })
        : first.name,
      title: started.value.map((session) => session.name).join('\n'),
      go: () => (shell.featurePage = { feature: 'automation', focus: first.id }),
    }
  )
})
</script>

<template>
  <PlaceLink v-if="origin" class="terminal-automation-origin" v-bind="origin" />
  <UFieldGroup
    v-if="takeover || exclusive"
    v-card-control
    class="terminal-automation"
    role="status"
  >
    <!-- A badge and a button of one text size: Nuxt UI's md badge is its xs button's size. -->
    <UBadge
      :color="takeover ? 'warning' : 'neutral'"
      variant="soft"
      size="md"
      :icon="takeover ? 'i-lucide-hand' : 'i-lucide-lock'"
      :label="
        takeover ? t('automation.takenBy', { name: takeover.name }) : t('automation.exclusive')
      "
      :title="
        takeover ? t('automation.takenBy', { name: takeover.name }) : t('automation.exclusive')
      "
      :ui="{ base: 'min-w-0', label: 'truncate' }"
    />
    <UButton
      :color="takeover ? 'warning' : 'neutral'"
      variant="soft"
      size="xs"
      class="shrink-0"
      :label="takeover ? t('automation.takeBack') : t('automation.exclusiveEnd')"
      @click="keepWindow(window, !!takeover)"
    />
  </UFieldGroup>
</template>

<style scoped>
.terminal-automation,
.terminal-automation-origin {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 45%;
}
.terminal-automation-origin {
  max-width: 30%;
}
</style>
