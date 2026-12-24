<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DeviceSummary } from '../../../../shared/presence'
import { api, apiContext, segment } from '../../api/api'
import { confirmAction } from '../../composables/dialogs'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { useTimeFormat } from '../../composables/time-format'
import { timelineModes, useTimelineMode } from '../../composables/feature/timeline-mode'
import { useDeviceHistory } from '../../composables/devices/device-history'
import { activityWindows, viewLabel } from '../../utils/devices/device-activity'
import FeatureGroup from '../feature/FeatureGroup.vue'
import FeatureTimeline from '../feature/FeatureTimeline.vue'
import FeatureSkeleton from '../feature/FeatureSkeleton.vue'
import FeatureFailure from '../feature/FeatureFailure.vue'
import PlaceLink from '../PlaceLink.vue'
import SegmentedControl from '../SegmentedControl.vue'

const props = defineProps<{ device: DeviceSummary }>()
const { t } = useI18n()
const scene = useCanvasScene()
const time = useTimeFormat()
const { rows, pending, failure, next, loadMore, retry } = useDeviceHistory(() => props.device)
const dots = computed(() => activityWindows(rows.value))
const mode = useTimelineMode('devices')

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
  <FeatureGroup rule :title="t('devices.activity')">
    <template v-if="device.recent.length" #actions>
      <SegmentedControl
        v-model="mode"
        class="ms-auto"
        :items="timelineModes()"
        :label="t('devices.activity')"
      />
      <UButton
        v-if="device.signedIn"
        class="shrink-0"
        icon="i-lucide-trash-2"
        color="error"
        variant="ghost"
        size="xs"
        :title="t('devices.clear')"
        :aria-label="t('devices.clear')"
        @click="clearHistory"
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
          :label="viewLabel(row)"
          :go="scene.peers.link(row)"
        />
      </li>
    </ol>
    <FeatureTimeline v-else v-slot="{ dot }" :dots="dots">
      <div
        v-for="[id, { latest, targets }] in dot.canvases"
        :key="id"
        class="flex min-w-0 items-center gap-x-2 gap-y-1 flex-wrap"
      >
        <PlaceLink
          icon="i-lucide-panels-top-left"
          :label="latest.canvas.name"
          :go="scene.peers.link(latest)"
        />
        <span
          v-for="[cardId, { view, count }] in targets"
          :key="cardId"
          class="flex min-w-0 items-center gap-1"
        >
          <PlaceLink
            icon="i-lucide-box"
            :label="view.card?.name || cardId"
            :go="scene.peers.link(view, true)"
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
