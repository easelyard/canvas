<script setup lang="ts">
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFeatureHeader } from '../../composables/workspace/feature-header'
import { useShellStore } from '../../stores/shell'
import { useWorkspaceStore } from '../../stores/workspace'
import FeatureEmpty from '../FeatureEmpty.vue'
import FeaturePage from '../FeaturePage.vue'
import FeatureSkeleton from '../FeatureSkeleton.vue'
import DeviceCard from './DeviceCard.vue'
import DeviceHistory from './DeviceHistory.vue'

const props = defineProps<{ focus?: string }>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
const shell = useShellStore()
const selected = computed(() => workspace.devices.find((device) => device.id === props.focus))
function show(focus?: string) {
  shell.featurePage = { feature: 'devices', focus }
}
useFeatureHeader(() =>
  props.focus
    ? {
        title: selected.value?.name || t('devices.title'),
        hideCounts: true,
        back: { label: t('devices.title'), onClick: () => show() },
      }
    : undefined,
)
// A device disappears when it has neither a page nor retained activity.
watch([selected, () => workspace.pageKey], ([current, key]) => {
  if (props.focus && key && !current) show()
})
</script>

<template>
  <FeaturePage :key="focus">
    <FeatureSkeleton v-if="!workspace.pageKey" variant="card" :rows="2" />
    <template v-else-if="selected">
      <DeviceCard :device="selected" detail />
      <DeviceHistory :device="selected" />
    </template>
    <div v-else-if="workspace.devices.length" class="device-cards">
      <DeviceCard
        v-for="device in workspace.devices"
        :key="device.id"
        :device="device"
        @open="show(device.id)"
      />
    </div>
    <FeatureEmpty v-else icon="i-lucide-monitor-smartphone" :title="t('devices.noDevices')" />
  </FeaturePage>
</template>

<style scoped>
.device-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
  gap: 12px;
  padding-inline: var(--feature-page-gutter);
}
</style>
