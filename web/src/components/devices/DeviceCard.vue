<script setup lang="ts">
import UAvatar from '@nuxt/ui/components/Avatar.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DeviceSummary } from '../../../../shared/presence'
import { api, apiContext, segment } from '../../api/api'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { confirmAction } from '../../composables/dialogs'
import { removeSignedOut } from '../../composables/devices/device-history'
import { viewLabel } from '../../utils/devices/device-activity'
import CopyId from '../CopyId.vue'
import FeatureCard from '../feature/FeatureCard.vue'
import FeatureTimeline from '../feature/FeatureTimeline.vue'
import PlaceLink from '../PlaceLink.vue'

const props = defineProps<{ device: DeviceSummary; detail?: boolean }>()
const emit = defineEmits<{ open: [] }>()
const { t } = useI18n()
const scene = useCanvasScene()
const recent = computed(() =>
  props.device.recent.map((row) => ({
    id: row.id,
    from: row.startedAt,
    to: row.activeAt,
    label: viewLabel(row),
  })),
)

function signOut() {
  const { id, name } = props.device
  const context = apiContext()
  void confirmAction({
    title: t('devices.signOutTitle'),
    description: t('devices.signOutBody', { name }),
    button: t('devices.signOut'),
    danger: true,
    submit: () => api(`/api/devices/${segment(id)}/logout`, { method: 'POST' }, context),
  })
}
</script>

<template>
  <FeatureCard
    class="content-start"
    :detail="detail"
    :inactive="!device.signedIn"
    :open-label="device.name"
    :data-device="device.id"
    :aria-label="device.name"
    @open="emit('open')"
  >
    <header class="flex min-w-0 items-center gap-2">
      <UAvatar :src="device.avatar" :alt="device.name" size="sm" />
      <h2
        class="truncate text-sm font-semibold"
        :class="device.signedIn ? 'text-highlighted' : 'text-muted'"
        :title="device.name"
      >
        {{ device.name }}
      </h2>
      <span v-if="scene.session.deviceId === device.id" class="shrink-0 text-xs text-muted">
        {{ t('devices.thisDevice') }}
      </span>
      <template v-else-if="!device.signedIn">
        <span v-if="detail" class="shrink-0 text-xs text-muted">{{ t('devices.signedOut') }}</span>
        <UButton
          class="feature-card-control ms-auto shrink-0"
          color="error"
          variant="ghost"
          size="xs"
          icon="i-lucide-trash-2"
          :title="t('devices.forget')"
          :aria-label="t('devices.forget')"
          @click="removeSignedOut(device)"
        />
      </template>
      <UButton
        v-else
        class="feature-card-control ms-auto shrink-0"
        icon="i-lucide-circle-stop"
        color="error"
        variant="solid"
        size="xs"
        :label="t('devices.signOut')"
        @click="signOut"
      />
    </header>
    <CopyId v-if="detail" :id="device.id" class="justify-self-start" />
    <ul v-if="device.views.length" class="grid min-w-0 gap-1" :aria-label="t('devices.visible')">
      <li
        v-for="view in device.views"
        :key="view.canvas.id"
        class="flex min-w-0 items-center gap-2"
      >
        <PlaceLink icon="i-lucide-scan" :label="viewLabel(view)" :go="scene.peers.link(view)" />
        <span class="ms-auto shrink-0 text-xs text-dimmed tabular-nums">
          {{ Math.round(view.width) }} × {{ Math.round(view.height) }}
        </span>
      </li>
    </ul>
    <p v-else-if="device.signedIn" class="text-xs text-dimmed">{{ t('devices.noViews') }}</p>
    <FeatureTimeline
      v-if="!detail && recent.length"
      v-slot="{ dot }"
      compact
      :dots="recent"
      class="feature-card-log"
      :aria-label="t('devices.activity')"
    >
      <span class="truncate" :title="dot.label">{{ dot.label }}</span>
    </FeatureTimeline>
  </FeatureCard>
</template>
