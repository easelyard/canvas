<script lang="ts">
/** The list loads when it is first asked for; a card may fetch it ahead of that. */
export const loadTimeline = () => import('../files/AssetTimeline.vue')
</script>

<script setup lang="ts">
import { h, onMounted, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import FeatureSkeleton from '../feature/FeatureSkeleton.vue'
import TerminalDropDown from './TerminalDropDown.vue'
import { lazySurface } from '../../utils/lazy-surface'

// The window's Assets, dropped down over its terminal.
const AssetTimeline = lazySurface(loadTimeline, () =>
  h(FeatureSkeleton, { variant: 'row', rows: 3, delay: 0, raised: true }),
)
const { mobile } = defineProps<{
  window: { runtimeId: string; terminalId: string }
  mobile: boolean
  /** An Asset to scroll into view and expand. */
  requested?: { assetId: string }
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const dropDown = useTemplateRef<InstanceType<typeof TerminalDropDown>>('dropDown')
/** The skeleton counts its wait from here, not from when the list has loaded. */
const openedAt = Date.now()
const focus = () => dropDown.value?.focus()
// On desktop, Assets take keyboard focus until closed.
onMounted(() => {
  if (!mobile) focus()
})
defineExpose({ focus })
</script>

<template>
  <TerminalDropDown
    ref="dropDown"
    class="terminal-assets"
    storage="canvas:assets-height"
    :label="t('assets.title')"
    :mobile="mobile"
    @close="emit('close')"
  >
    <AssetTimeline
      class="terminal-assets-list"
      compact
      raised
      :focus="requested"
      :since="openedAt"
      :window="window"
    />
  </TerminalDropDown>
</template>

<style scoped>
.terminal-assets .terminal-assets-list {
  flex: 1;
  height: auto;
}
</style>
