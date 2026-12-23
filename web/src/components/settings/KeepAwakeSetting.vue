<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import USwitch from '@nuxt/ui/components/Switch.vue'
import {
  keepScreenAwake,
  retryScreenWakeLock,
  screenWakeLockState,
  screenWakeLockUnavailable,
} from '../../composables/screen-wake-lock'
import SettingRow from './SettingRow.vue'

// The switch shows on, off and waiting; the status says only why the screen is not kept awake.
const { t } = useI18n()
const on = computed(() => !screenWakeLockUnavailable.value && keepScreenAwake.value)
const lost = computed(() => {
  if (!on.value) return undefined
  if (screenWakeLockState.value === 'denied') return t('settings.wakeDenied')
  if (screenWakeLockState.value === 'released') return t('settings.wakePaused')
  return undefined
})
</script>

<template>
  <SettingRow :label="t('settings.keepAwake')" :status="screenWakeLockUnavailable || lost">
    <div class="flex items-center gap-2">
      <UButton
        v-if="lost"
        color="neutral"
        variant="ghost"
        size="xs"
        :aria-label="t('settings.retryWake')"
        @click="retryScreenWakeLock"
      >
        {{ t('common.retry') }}
      </UButton>
      <USwitch
        :model-value="on"
        :disabled="!!screenWakeLockUnavailable"
        :loading="keepScreenAwake && screenWakeLockState === 'pending'"
        :aria-label="t('settings.keepAwake')"
        @update:model-value="keepScreenAwake = $event"
      />
    </div>
  </SettingRow>
</template>
