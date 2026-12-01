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
// and sizes in MiB, as the app says sizes everywhere, saved as the server keeps them.
defineProps<{ field: Record<string, string> }>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
const saved = computed(() => workspace.settings?.recording ?? defaultRecordingLimits())
const MINUTE = 60,
  MIB = 1024 * 1024
const limits = [
  { key: 'maxSeconds', label: 'settings.recordingDuration', scale: MINUTE, max: 10080 },
  { key: 'maxBytes', label: 'settings.recordingSize', scale: MIB, max: 65536 },
  { key: 'dashcamSeconds', label: 'settings.dashcamDuration', scale: MINUTE, max: 1440 },
  { key: 'dashcamBytes', label: 'settings.dashcamSize', scale: MIB, max: 4096 },
] as const satisfies ReadonlyArray<{
  key: keyof RecordingLimits
  label: string
  scale: number
  max: number
}>
const shown = (value: RecordingLimits) =>
  Object.fromEntries(
    limits.map(({ key, scale }) => [key, Math.round(value[key] / scale)]),
  ) as Record<keyof RecordingLimits, number>
const draft = reactive(shown(saved.value))
watch(saved, (value) => Object.assign(draft, shown(value)))
/** What one field says, as the server keeps it. */
const asked = (key: keyof RecordingLimits) => {
  const limit = limits.find((item) => item.key === key)!
  return draft[key] * limit.scale
}

/**
 * Enter saves, and so does leaving the field; a field saves only itself, as the versions kept per
 * file does, so an edit made on another device to another limit is never undone by this one.
 */
function save(key: keyof RecordingLimits) {
  const value = asked(key)
  if (!Number.isFinite(value) || value === saved.value[key]) return
  void api<GlobalSettings>('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify({ recording: { [key]: value } }),
  }).catch((reason) => {
    Object.assign(draft, shown(saved.value))
    notify.error(reason)
  })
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
    <div class="flex items-center gap-2">
      <UInputNumber
        v-model="draft[limit.key]"
        :min="1"
        :max="limit.max"
        size="sm"
        class="w-28"
        :aria-label="t(limit.label)"
        @blur="save(limit.key)"
        @keydown.enter="save(limit.key)"
      />
      <span class="w-8 text-xs text-muted">{{
        t(limit.scale === MINUTE ? 'settings.minutes' : 'settings.mib')
      }}</span>
    </div>
  </UFormField>
</template>
