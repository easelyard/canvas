<script setup lang="ts">
import { reactive, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UFormField from '@nuxt/ui/components/FormField.vue'
import SettingNumber from './SettingNumber.vue'
import type { GlobalSettings } from '../../../../shared/settings'
import { write } from '../../api/api'
import { notify } from '../../composables/notify'

type Limits = GlobalSettings['devices']
const props = defineProps<{ field: Record<string, string>; settings: Limits }>()
const { t } = useI18n()
const draft = reactive({ ...props.settings })
const rows = [
  { key: 'historyHours', min: 0, max: 8760 },
  { key: 'historyRows', min: 1, max: 10000 },
] as const
for (const { key } of rows)
  watch(
    () => props.settings[key],
    (value) => (draft[key] = value),
  )
async function save(key: keyof Limits) {
  const value = draft[key]
  if (!Number.isInteger(value) || value === props.settings[key]) return
  try {
    await write('/api/settings', 'PATCH', { devices: { [key]: value } })
  } catch (error) {
    draft[key] = props.settings[key]
    notify.error(error)
  }
}
</script>

<template>
  <UFormField
    v-for="row in rows"
    :key="row.key"
    :label="t(`devices.${row.key}`)"
    :description="row.key === 'historyHours' ? t('devices.hoursHint') : undefined"
    orientation="horizontal"
    :ui="field"
  >
    <SettingNumber
      v-model="draft[row.key]"
      :min="row.min"
      :max="row.max"
      :label="t(`devices.${row.key}`)"
      @blur="save(row.key)"
      @enter="save(row.key)"
    />
  </UFormField>
</template>
