<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UIcon from '@nuxt/ui/components/Icon.vue'
import StatusDot from '../StatusDot.vue'
import { statusLabel } from '../../utils/status'
import { needsAttention, type ConnectionSummary } from '../../utils/workspace/canvas-status'

// A connection's health as glyphs only: one dot of its live work, or the ring that says why it
// has none. The sidebar rail and the panel's rows share this composition.
const props = defineProps<{
  summary: ConnectionSummary
  /** The listing is current, so a changed attention or done dot may pulse. */
  fresh?: boolean
  /**
   * The row's accessible name or visible words already carry the health. The glyphs then
   * illustrate only: no title, no label, hidden from assistive technology.
   */
  decorative?: boolean
}>()
const { t } = useI18n()
const dotStatus = computed(() => props.summary.status ?? 'unknown')
const pulse = computed(() => !!props.fresh && needsAttention(dotStatus.value))
const label = computed(() => {
  const summary = props.summary
  if (summary.state === 'online') return statusLabel(dotStatus.value)
  if (summary.state === 'partial')
    return t('app.connectionPartial', { online: summary.online, total: summary.total })
  if (summary.state === 'failed') return t('app.connectionFailed')
  if (summary.state === 'offline') return t('app.connectionOffline')
  if (summary.state === 'connecting') return t('app.checkingConnection')
  return t('app.connectionUnconfigured')
})
</script>

<template>
  <span
    class="connection-health inline-flex items-center gap-[3px]"
    :title="decorative ? undefined : label"
    :role="decorative ? undefined : 'img'"
    :aria-label="decorative ? undefined : label"
    :aria-hidden="decorative ? 'true' : undefined"
  >
    <template v-if="summary.state === 'online'">
      <StatusDot :status="dotStatus" :pulse="pulse" decorative />
    </template>
    <template v-else-if="summary.state === 'partial'">
      <UIcon
        name="i-lucide-circle-dashed"
        class="size-[10px] shrink-0"
        :class="summary.failed ? 'text-error' : 'text-dimmed'"
      />
      <StatusDot :status="dotStatus" :pulse="pulse" decorative />
    </template>
    <UIcon
      v-else-if="summary.state === 'failed'"
      name="i-lucide-circle-alert"
      class="size-[10px] shrink-0 text-error"
    />
    <UIcon
      v-else-if="summary.state === 'offline' || summary.state === 'unconfigured'"
      name="i-lucide-circle-dashed"
      class="size-[10px] shrink-0 text-dimmed"
    />
    <UIcon
      v-else
      name="i-lucide-loader-circle"
      class="size-[12px] shrink-0 text-dimmed motion-safe:animate-spin"
    />
  </span>
</template>
