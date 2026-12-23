<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { AutomationSettings } from '../../../../shared/settings'
import SettingLimit from './SettingLimit.vue'

defineProps<{ settings: AutomationSettings }>()
const { t } = useI18n()
const rows = [
  { key: 'sessionLimit', min: 1, max: 32 },
  { key: 'promptSeconds', min: 5, max: 3600 },
  { key: 'takeoverIdleMinutes', min: 1, max: 1440 },
  { key: 'sessionIdleHours', min: 1, max: 24 * 365 },
  { key: 'logRows', min: 10, max: 10_000 },
  { key: 'logDays', min: 1, max: 3650 },
] as const
</script>

<template>
  <SettingLimit
    v-for="{ key, min, max } in rows"
    :key="`${key}:${settings[key]}`"
    group="automation"
    :name="key"
    :value="settings[key]"
    :label="t(`settings.automation.${key}`)"
    :min="min"
    :max="max"
  />
</template>
