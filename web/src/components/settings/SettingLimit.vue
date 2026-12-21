<script setup lang="ts">
import { ref, watch } from 'vue'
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
const draft = ref(shown())
watch(
  () => value,
  () => (draft.value = shown()),
)

async function save() {
  const requested = draft.value * scale
  if (!Number.isInteger(requested) || requested === value) return
  try {
    await write('/api/settings', 'PATCH', { [group]: { [name]: requested } })
  } catch (error) {
    if (requested === draft.value * scale) draft.value = shown()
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
    <SettingNumber v-model="draft" :min="min" :max="max" :label="label" @blur="save" @enter="save">
      <template v-if="unit" #default>{{ unit }}</template>
    </SettingNumber>
  </UFormField>
</template>
