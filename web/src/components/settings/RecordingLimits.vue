<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UInputNumber from '@nuxt/ui/components/InputNumber.vue'
import {
  defaultRecordingLimits,
  type GlobalSettings,
  type RecordingLimits,
} from '../../../../shared/settings'
import { api } from '../../api/api'
import { useWorkspaceStore } from '../../stores/workspace'
import { notify } from '../../composables/notify'

// Where every recording stops and what a dashcam keeps, for the whole instance: times in minutes
// and sizes in megabytes, as a reader thinks of them, saved as the server keeps them.
defineProps<{ field: Record<string, string> }>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
const saved = computed(() => workspace.settings?.recording ?? defaultRecordingLimits())
const MINUTE = 60,
  MEGABYTE = 1024 * 1024
const limits = [
  {
    key: 'maxSeconds',
    label: 'settings.recordingDuration',
    scale: MINUTE,
    unit: 'minute',
    max: 10080,
  },
  {
    key: 'maxBytes',
    label: 'settings.recordingSize',
    scale: MEGABYTE,
    unit: 'megabyte',
    max: 65536,
  },
  {
    key: 'dashcamSeconds',
    label: 'settings.dashcamDuration',
    scale: MINUTE,
    unit: 'minute',
    max: 1440,
  },
  {
    key: 'dashcamBytes',
    label: 'settings.dashcamSize',
    scale: MEGABYTE,
    unit: 'megabyte',
    max: 4096,
  },
] as const satisfies ReadonlyArray<{ key: keyof RecordingLimits; [name: string]: unknown }>
const shown = (value: RecordingLimits) =>
  Object.fromEntries(limits.map(({ key, scale }) => [key, Math.round(value[key] / scale)]))
const draft = reactive(shown(saved.value))
watch(saved, (value) => Object.assign(draft, shown(value)))

/** Enter saves, and so does leaving the field; a value unchanged saves nothing. */
async function save(key: keyof RecordingLimits, scale: number) {
  const value = draft[key]! * scale
  if (!Number.isFinite(value) || value === saved.value[key]) return
  try {
    await api<GlobalSettings>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ recording: { ...saved.value, [key]: value } }),
    })
  } catch (reason) {
    draft[key] = Math.round(saved.value[key] / scale)
    notify.error(reason)
  }
}
</script>

<template>
  <UFormField
    v-for="limit in limits"
    :key="limit.key"
    :label="t(limit.label)"
    orientation="horizontal"
    :ui="field"
  >
    <UInputNumber
      v-model="draft[limit.key]"
      :min="1"
      :max="limit.max"
      :format-options="{ style: 'unit', unit: limit.unit, unitDisplay: 'short' }"
      size="sm"
      class="w-32"
      :aria-label="t(limit.label)"
      @blur="save(limit.key, limit.scale)"
      @keydown.enter="save(limit.key, limit.scale)"
    />
  </UFormField>
</template>
