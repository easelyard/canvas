<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFeatureHeader } from '../composables/feature/feature-header'
import { useCanvasScene } from '../composables/canvas/scene/scene'
import FeatureEmpty from '../components/feature/FeatureEmpty.vue'
import FeaturePage from '../components/feature/FeaturePage.vue'
import FeatureSkeleton from '../components/feature/FeatureSkeleton.vue'
import DeviceCard from '../components/devices/DeviceCard.vue'
import DeviceHistory from '../components/devices/DeviceHistory.vue'

const props = defineProps<{ focus?: string }>()
const { t } = useI18n()
const { route, workspace } = useCanvasScene()
const selected = computed(() => workspace.devices.find((device) => device.id === props.focus))
useFeatureHeader(() =>
  props.focus
    ? {
        title: selected.value?.name || t('devices.title'),
        hideCounts: true,
        back: { label: t('devices.title'), onClick: () => route.parent() },
      }
    : undefined,
)
// A device disappears when it has neither a page nor retained activity.
watchEffect(() => {
  if (props.focus && workspace.pageKey && !selected.value) route.parent(undefined, true)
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
        @open="route.feature('devices', device.id)"
      />
    </div>
    <FeatureEmpty v-else icon="i-lucide-monitor-smartphone" :title="t('devices.noDevices')" />
  </FeaturePage>
</template>

<style scoped>
.device-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
  gap: 0.75rem;
  padding-inline: var(--feature-page-gutter);
}
</style>
