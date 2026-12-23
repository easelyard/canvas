<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { RecordingLimits } from '../../../../shared/settings'
import SettingLimit from './SettingLimit.vue'

defineProps<{ settings: RecordingLimits }>()
const { t } = useI18n()
const MINUTE = 60,
  MIB = 1024 * 1024
const limits = [
  { key: 'maxSeconds', label: 'settings.recordingDuration', scale: MINUTE, max: 10080 },
  { key: 'maxBytes', label: 'settings.recordingSize', scale: MIB, max: 65536 },
  { key: 'dashcamSeconds', label: 'settings.dashcamDuration', scale: MINUTE, max: 1440 },
  { key: 'dashcamBytes', label: 'settings.dashcamSize', scale: MIB, max: 4096 },
] as const
</script>

<template>
  <SettingLimit
    v-for="{ key, label, scale, max } in limits"
    :key="`${key}:${settings[key]}`"
    group="recording"
    :name="key"
    :value="settings[key]"
    :label="t(label)"
    :min="1"
    :max="max"
    :scale="scale"
    :unit="t(scale === MINUTE ? 'settings.minutes' : 'settings.mib')"
  />
</template>
