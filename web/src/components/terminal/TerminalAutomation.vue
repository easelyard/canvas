<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { vCardControl } from '../../composables/canvas/card-control'
import { keepWindow, useAutomation } from '../../composables/workspace/automation'
import { useMobileLayout } from '../../composables/mobile-layout'

// What automation does to a terminal, over its top edge where every viewer sees it, as a browser
// shows a page paused in its debugger: a session controls it, with 收回, or people keep it to
// themselves, quieter, with 结束. It is the terminal's only mark of automation, whatever the
// viewer's Features; a preview that only shows says it without the action.
const props = defineProps<{ runtimeId: string; windowId: string; readOnly?: boolean }>()
const { t } = useI18n()
const automation = useAutomation()
const touch = useMobileLayout()
const window = computed(() => ({ runtimeId: props.runtimeId, windowId: props.windowId }))
const banner = computed(() => {
  const takeover = automation.takeover(props.runtimeId, props.windowId)
  if (takeover)
    return {
      tone: 'warning' as const,
      icon: 'i-lucide-hand',
      label: t('automation.controlling', { name: takeover.name }),
      action: { label: t('automation.takeBack'), keep: true },
    }
  if (automation.exclusive(props.runtimeId, props.windowId))
    return {
      tone: 'neutral' as const,
      icon: 'i-lucide-lock',
      label: t('automation.exclusive'),
      action: { label: t('automation.exclusiveEnd'), keep: false },
    }
  return undefined
})
</script>

<template>
  <div
    v-if="banner"
    v-card-control
    class="terminal-notice terminal-banner"
    :class="`terminal-banner-${banner.tone}`"
    role="status"
  >
    <UIcon :name="banner.icon" class="size-3.5 shrink-0" />
    <span class="terminal-banner-label">{{ banner.label }}</span>
    <UButton
      v-if="!readOnly"
      :color="banner.tone"
      variant="soft"
      :size="touch ? 'md' : 'xs'"
      :label="banner.action.label"
      @click="keepWindow(window, banner.action.keep)"
    />
  </div>
</template>
