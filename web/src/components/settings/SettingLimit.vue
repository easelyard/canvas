<script setup lang="ts">
import { ref } from 'vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import { write } from '../../api/api'
import { notify } from '../../composables/notify'
import { settingsField } from '../../utils/settings/settings-field'
import SettingNumber from './SettingNumber.vue'

// A draft belongs to its field. Workspace snapshots often change other settings mid-edit.
const {
  group,
  name,
  value,
  scale = 1,
} = defineProps<{
  group: 'recording' | 'automation' | 'devices'
  name: string
  value: number
  label: string
  description?: string
  min: number
  max: number
  scale?: number
  unit?: string
}>()
const shown = () => Math.round(value / scale)
// The parent keys this control by its value, so a new snapshot starts a fresh draft.
const draft = ref<number | undefined>(shown())

async function save() {
  draft.value ??= shown()
  const requested = draft.value
  if (requested === shown()) return
  try {
    await write('/api/settings', 'PATCH', { [group]: { [name]: requested * scale } })
  } catch (error) {
    if (draft.value === requested) draft.value = shown()
    notify.error(error)
  }
}
</script>

<template>
  <UFormField
    :label="label"
    :description="description"
    orientation="horizontal"
    :ui="settingsField"
  >
    <SettingNumber v-model="draft" :min="min" :max="max" :label="label" @blur="save">
      <template v-if="unit" #default>{{ unit }}</template>
    </SettingNumber>
  </UFormField>
</template>
