<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UInputNumber from '@nuxt/ui/components/InputNumber.vue'
import type { AutomationSettings, GlobalSettings } from '../../../../shared/settings'
import { api } from '../../api/api'
import { notify } from '../../composables/notify'

// How long automation waits and keeps things, for the whole instance. A number saves when it is
// left or entered, like the versions kept per file.
const props = defineProps<{ field: Record<string, string>; settings: AutomationSettings }>()
const { t } = useI18n()
type Key = keyof AutomationSettings
const draft = reactive({ ...props.settings })
watch(
  () => props.settings,
  (value) => Object.assign(draft, value),
)
const rows = computed(() =>
  (
    [
      ['sessionLimit', 1, 32],
      ['promptSeconds', 5, 3600],
      ['takeoverIdleMinutes', 1, 1440],
      ['sessionIdleHours', 1, 24 * 365],
      ['logRows', 10, 10_000],
      ['logDays', 1, 3650],
    ] as Array<[Key, number, number]>
  ).map(([key, min, max]) => ({ key, min, max, label: t(`settings.automation.${key}`) })),
)
function save(key: Key) {
  const value = draft[key]
  if (!Number.isInteger(value) || value === props.settings[key]) return
  void api<GlobalSettings>('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify({ automation: { [key]: value } }),
  }).catch((reason) => {
    draft[key] = props.settings[key]
    notify.error(reason)
  })
}
</script>

<template>
  <UFormField
    v-for="row in rows"
    :key="row.key"
    :label="row.label"
    orientation="horizontal"
    :ui="field"
  >
    <UInputNumber
      v-model="draft[row.key]"
      :min="row.min"
      :max="row.max"
      size="sm"
      class="w-28"
      :aria-label="row.label"
      @blur="save(row.key)"
      @keydown.enter="save(row.key)"
    />
  </UFormField>
</template>
