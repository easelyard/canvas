<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import FeatureGroup from '../components/feature/FeatureGroup.vue'
import { removeSignedOut } from '../composables/devices/device-history'
import { useFeatureHeader } from '../composables/feature/feature-header'
import { useCanvasScene } from '../composables/canvas/scene/scene'
import FeatureEmpty from '../components/feature/FeatureEmpty.vue'
import FeaturePage from '../components/feature/FeaturePage.vue'
import FeatureSkeleton from '../components/feature/FeatureSkeleton.vue'
import DeviceCard from '../components/devices/DeviceCard.vue'
import DeviceHistory from '../components/devices/DeviceHistory.vue'

const props = defineProps<{ focus?: string }>()
const { t } = useI18n()
const { route, workspace, session } = useCanvasScene()
const signedIn = computed(() =>
  workspace.devices
    .filter((d) => d.signedIn)
    .sort((a, b) => Number(b.id === session.deviceId) - Number(a.id === session.deviceId)),
)
const groups = computed(() => {
  const signedOut = workspace.devices
    .filter((d) => !d.signedIn)
    .sort((a, b) => (b.recent[0]?.activeAt ?? 0) - (a.recent[0]?.activeAt ?? 0))
  return [
    { title: 'devices.signedIn', items: signedIn.value, history: false },
    { title: 'devices.signedOut', items: signedOut, history: true },
  ] as const
})
const selected = computed(() => workspace.devices.find((device) => device.id === props.focus))
useFeatureHeader(() =>
  props.focus
    ? {
        title: selected.value?.name || t('devices.title'),
        back: { label: t('devices.title'), onClick: () => route.parent() },
      }
    : { title: t('devices.title'), count: t('devices.count', signedIn.value.length) },
)
// A device disappears when it has neither a login nor retained activity.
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
    <template v-else-if="workspace.devices.length">
      <template v-for="group in groups" :key="group.title">
        <FeatureGroup v-if="group.items.length" :title="t(group.title)" :rule="group.history">
          <template v-if="group.history" #actions>
            <UButton
              color="error"
              variant="ghost"
              size="xs"
              icon="i-lucide-trash-2"
              :label="t('devices.clear')"
              @click="removeSignedOut()"
            />
          </template>
          <div class="feature-cards">
            <DeviceCard
              v-for="device in group.items"
              :key="device.id"
              :device="device"
              @open="route.feature('devices', device.id)"
            />
          </div>
        </FeatureGroup>
      </template>
    </template>
    <FeatureEmpty v-else icon="i-lucide-monitor-smartphone" :title="t('devices.noDevices')" />
  </FeaturePage>
</template>
