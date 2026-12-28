<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import CardNotice from '../CardNotice.vue'
import { vCardControl } from '../../composables/canvas/card-control'
import { keepWindow, stopEdit } from '../../composables/automation/actions'
import { useAutomation } from '../../composables/automation/automation'
import { useMobileLayout } from '../../composables/mobile-layout'
import type { TerminalRef } from '../../../../shared/ids'
import type { Edit } from '../../../../shared/operations'

const { compact, terminal, edit } = defineProps<{
  terminal?: TerminalRef
  edit?: Edit
  readOnly?: boolean
  compact?: boolean
}>()
const { t } = useI18n()
const automation = useAutomation()
const touch = useMobileLayout()
const buttonSize = computed(() => (touch.value && !compact ? 'md' : 'xs'))
const banner = computed(() => {
  // A session card supplies only its own held terminal, even when no window is mounted.
  if (compact && terminal)
    return {
      label: t('automation.inControl'),
      active: true,
      reclaim: () => keepWindow(terminal, true),
    }
  if (edit?.active) {
    const action = edit.kind === 'canvas' ? 'automation.arranging' : 'automation.editing'
    return {
      label: compact ? t('automation.inControl') : t(action, { name: edit.name }),
      active: true,
      reclaim: () => stopEdit(edit, false),
    }
  }
  if (!terminal) return
  const { terminalId } = terminal
  const hold = automation.takeover(terminalId)
  if (hold || automation.exclusive(terminalId))
    return {
      label: hold ? t('automation.controlling', { name: hold.name }) : t('automation.exclusive'),
      active: !!hold,
      reclaim: () => keepWindow(terminal, !!hold),
    }
  return undefined
})
</script>

<template>
  <component
    :is="compact ? 'div' : CardNotice"
    v-if="banner"
    v-card-control
    v-bind="
      compact
        ? {
            class: [
              'relative z-2 ms-auto flex shrink-0 items-center gap-1',
              banner.active ? 'text-warning' : 'text-muted',
            ],
          }
        : { centered: true, tone: banner.active ? 'warning' : undefined }
    "
    role="status"
  >
    <UIcon
      v-if="!compact"
      :name="banner.active ? 'i-lucide-hand' : 'i-lucide-lock'"
      class="size-3.5 shrink-0"
    />
    <span class="min-w-0 truncate" :title="banner.label">{{ banner.label }}</span>
    <template v-if="!readOnly">
      <UButton
        v-if="banner.reclaim"
        :color="banner.active ? 'warning' : 'neutral'"
        variant="soft"
        :size="buttonSize"
        :label="t(banner.active ? 'automation.takeBack' : 'automation.exclusiveEnd')"
        @click="banner.reclaim()"
      />
      <UButton
        v-if="edit?.undo"
        color="neutral"
        variant="soft"
        :size="buttonSize"
        icon="i-lucide-undo-2"
        :title="t('automation.stopUndo')"
        :aria-label="t('automation.stopUndo')"
        @click="stopEdit(edit, true)"
      />
    </template>
  </component>
</template>
