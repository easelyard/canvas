<script setup lang="ts">
import UAvatar from '@nuxt/ui/components/Avatar.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DeviceSummary, DeviceView } from '../../../../shared/presence'
import { api, apiContext, segment } from '../../api/api'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { device as localDevice } from '../../composables/workspace/device'
import { confirmAction } from '../../composables/workspace/dialogs'
import { visitDeviceView } from '../../composables/workspace/presence'
import CopyId from '../CopyId.vue'
import FeatureTimeline from '../FeatureTimeline.vue'
import PlaceLink from '../PlaceLink.vue'

const props = defineProps<{ device: DeviceSummary; detail?: boolean }>()
const emit = defineEmits<{ open: [] }>()
const { t } = useI18n()
const scene = useCanvasScene()
const label = (view: DeviceView) =>
  [view.canvasName, view.resourceName || view.resourceId].filter(Boolean).join(' · ')
const recent = computed(() =>
  props.device.recent.map((row) => ({
    id: row.id,
    from: row.startedAt,
    to: row.activeAt,
    label: label(row),
  })),
)

function clearHistory() {
  const { id, name } = props.device
  const context = apiContext()
  void confirmAction({
    title: t('devices.clearTitle'),
    description: t('devices.clearBody', { name }),
    button: t('devices.clear'),
    danger: true,
    submit: () => api(`/api/devices/${segment(id)}/history`, { method: 'DELETE' }, context),
  })
}
</script>

<template>
  <article
    class="device-card"
    :class="{ detail }"
    :data-device="device.id"
    :aria-label="device.name"
  >
    <button
      v-if="!detail"
      type="button"
      class="absolute inset-0 z-1 cursor-pointer rounded-lg focus-visible:outline-2 focus-visible:outline-primary"
      :aria-label="device.name"
      @click="emit('open')"
    />
    <header class="flex min-w-0 items-center gap-2">
      <UAvatar :src="device.avatar" :alt="device.name" size="sm" />
      <h2 class="truncate text-sm font-semibold text-highlighted" :title="device.name">
        {{ device.name }}
      </h2>
      <span v-if="localDevice.id === device.id" class="shrink-0 text-xs text-muted">
        {{ t('devices.thisDevice') }}
      </span>
      <UButton
        v-if="detail && recent.length"
        class="ms-auto shrink-0"
        icon="i-lucide-trash-2"
        color="error"
        variant="ghost"
        size="xs"
        :title="t('devices.clear')"
        :aria-label="t('devices.clear')"
        @click="clearHistory"
      />
    </header>
    <CopyId v-if="detail" :id="device.id" class="justify-self-start" />
    <ul v-if="device.views.length" class="grid min-w-0 gap-1" :aria-label="t('devices.visible')">
      <li v-for="view in device.views" :key="view.canvas" class="flex min-w-0 items-center gap-2">
        <PlaceLink
          class="relative z-2"
          icon="i-lucide-scan"
          :label="label(view)"
          :go="() => visitDeviceView(scene, view)"
        />
        <span class="ms-auto shrink-0 text-xs text-dimmed tabular-nums">
          {{ Math.round(view.width) }} × {{ Math.round(view.height) }}
        </span>
      </li>
    </ul>
    <p v-else class="text-xs text-dimmed">{{ t('devices.noViews') }}</p>
    <FeatureTimeline
      v-if="!detail && recent.length"
      v-slot="{ dot }"
      compact
      :dots="recent"
      class="device-recent"
      :aria-label="t('devices.activity')"
    >
      <span class="truncate" :title="dot.label">{{ dot.label }}</span>
    </FeatureTimeline>
  </article>
</template>

<style scoped>
.device-card {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-elevated);
}
.device-card:not(.detail):hover {
  border-color: var(--ui-border-accented);
}
.device-card.detail {
  border: 0;
  padding: 0 var(--feature-page-gutter) 12px;
  background: transparent;
}
.device-recent {
  padding: 6px 8px;
  border-radius: calc(var(--ui-radius) * 1.5);
  background: var(--ui-bg-muted);
}
</style>
