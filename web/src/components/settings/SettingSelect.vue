<script setup lang="ts" generic="T extends string">
import { computed } from 'vue'
import USelect from '@nuxt/ui/components/Select.vue'
import { settingsSelect } from '../../utils/settings/settings-field'
import SettingRow from './SettingRow.vue'

// A settings row that chooses one of a few values.
const { items } = defineProps<{
  label: string
  items: { value: T; label: string }[]
  code?: boolean
}>()
const value = defineModel<T>({ required: true })
// USelect cannot infer its value from a type parameter.
const options = computed<{ value: string; label: string }[]>(() => items)
</script>

<template>
  <SettingRow :label="label" :code="code">
    <USelect
      v-bind="settingsSelect"
      :model-value="value as string"
      :items="options"
      :aria-label="label"
      @update:model-value="value = $event as T"
    />
  </SettingRow>
</template>
