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
/** What the fields say, as the server keeps it. */
const asked = (): RecordingLimits =>
  Object.fromEntries(
    limits.map(({ key, scale }) => [key, draft[key] * scale]),
  ) as unknown as RecordingLimits

/**
 * Enter saves, and so does leaving the field; one change saves once. All four are sent as the
 * fields say them, so a second edit made before the first is saved cannot undo it.
 */
let saving = false
async function save() {
  const values = asked()
  const keys = Object.keys(values) as Array<keyof RecordingLimits>
  if (saving || keys.some((key) => !Number.isFinite(values[key]))) return
  if (keys.every((key) => values[key] === saved.value[key])) return
  saving = true
  try {
    await api<GlobalSettings>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ recording: values }),
    })
  } catch (reason) {
    Object.assign(draft, shown(saved.value))
    notify.error(reason)
  } finally {
    saving = false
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
    <div class="flex items-center gap-2">
      <UInputNumber
        v-model="draft[limit.key]"
        :min="1"
        :max="limit.max"
        size="sm"
        class="w-28"
        :aria-label="t(limit.label)"
        @blur="save"
        @keydown.enter="save"
      />
      <span class="w-8 text-xs text-muted">{{
        limit.scale === MINUTE ? t('settings.minutes') : 'MiB'
      }}</span>
    </div>
  </UFormField>
</template>
