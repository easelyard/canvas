<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { useLocalStorage } from '@vueuse/core'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DeviceSummary, DeviceView } from '../../../../shared/presence'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { useTimeFormat } from '../../composables/time-format'
import { useDeviceHistory } from '../../composables/workspace/device-history'
import { visitDeviceView } from '../../composables/workspace/presence'
import { activityWindows } from '../../utils/workspace/device-activity'
import FeatureGroup from '../FeatureGroup.vue'
import FeatureTimeline from '../FeatureTimeline.vue'
import FeatureSkeleton from '../FeatureSkeleton.vue'
import FeatureFailure from '../FeatureFailure.vue'
import PlaceLink from '../PlaceLink.vue'
import SegmentedControl from '../SegmentedControl.vue'

const props = defineProps<{ device: DeviceSummary }>()
const { t } = useI18n()
const scene = useCanvasScene()
const time = useTimeFormat()
const { rows, pending, failure, next, loadMore, retry } = useDeviceHistory(() => props.device)
const dots = computed(() => activityWindows(rows.value))
const mode = useLocalStorage<'time' | 'raw'>('canvas:devices:timeline-mode', 'time', {
  writeDefaults: false,
})
const modes = computed(() => [
  { value: 'time' as const, label: t('automation.timelineTime') },
  { value: 'raw' as const, label: t('automation.timelineRaw') },
])
function target(view: DeviceView) {
  return view.resourceName || view.resourceId || t('devices.canvas')
}
</script>

<template>
  <FeatureGroup rule :title="t('devices.activity')">
    <template v-if="device.recent.length" #actions>
      <SegmentedControl
        v-model="mode"
        class="ms-auto"
        :items="modes"
        :label="t('devices.activity')"
      />
    </template>
    <FeatureFailure v-if="failure" :error="failure" compact @retry="retry" />
    <FeatureSkeleton v-if="pending && !rows.length" />
    <p v-else-if="!rows.length && !failure" class="text-xs text-dimmed">
      {{
        scene.workspace.settings?.devices.historyHours === 0
          ? t('devices.historyOff')
          : t('devices.noActivity')
      }}
    </p>
    <ol v-else-if="mode === 'raw'" class="grid gap-1">
      <li
        v-for="row in rows"
        :key="row.id"
        class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs"
      >
        <time class="text-dimmed tabular-nums">
          {{ time.when(row.startedAt) }}
          <template v-if="row.activeAt - row.startedAt >= 60_000">
            – {{ time.when(row.activeAt) }}
          </template>
        </time>
        <PlaceLink
          icon="i-lucide-panels-top-left"
          class="max-w-full"
          :label="[row.canvasName, row.resourceName || row.resourceId].filter(Boolean).join(' · ')"
          :go="() => visitDeviceView(scene, row)"
        />
      </li>
    </ol>
    <FeatureTimeline v-else v-slot="{ dot }" :dots="dots">
      <div
        v-for="[id, canvas] in dot.canvases"
        :key="id"
        class="flex min-w-0 items-center gap-x-2 gap-y-1 flex-wrap"
      >
        <span class="truncate" :title="canvas.name">{{ canvas.name }}</span>
        <span
          v-for="{ view, count } in canvas.targets.values()"
          :key="view.id"
          class="flex min-w-0 items-center gap-1"
        >
          <PlaceLink
            :icon="view.resourceId ? 'i-lucide-box' : 'i-lucide-scan'"
            :label="target(view)"
            :go="() => visitDeviceView(scene, view)"
          />
          <span v-if="count > 1" class="text-dimmed tabular-nums">×{{ count }}</span>
        </span>
      </div>
    </FeatureTimeline>
    <div v-if="next && !failure" class="mt-4 flex justify-center">
      <UButton
        variant="ghost"
        color="neutral"
        size="sm"
        :label="t('devices.older')"
        :loading="pending"
        @click="loadMore"
      />
    </div>
  </FeatureGroup>
</template>
