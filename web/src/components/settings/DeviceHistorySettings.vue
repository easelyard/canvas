<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { DeviceSettings } from '../../../../shared/settings'
import SettingLimit from './SettingLimit.vue'

defineProps<{ settings: DeviceSettings }>()
const { t } = useI18n()
const rows = [
  { key: 'historyHours', min: 0, max: 8760 },
  { key: 'historyRows', min: 1, max: 10000 },
] as const
</script>

<template>
  <SettingLimit
    v-for="{ key, min, max } in rows"
    :key="`${key}:${settings[key]}`"
    group="devices"
    :name="key"
    :value="settings[key]"
    :label="t(`devices.${key}`)"
    :description="key === 'historyHours' ? t('devices.hoursHint') : undefined"
    :min="min"
    :max="max"
  />
</template>
