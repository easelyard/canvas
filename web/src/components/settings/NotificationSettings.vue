<script setup lang="ts">
import { computed, onScopeDispose, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import USwitch from '@nuxt/ui/components/Switch.vue'
import SegmentedControl from '../SegmentedControl.vue'
import {
  notificationDoneToast,
  notificationSettingsError,
  notificationSoundEnabled,
  notificationSoundSupported,
  notificationSystemEnabled,
  refreshNotificationPermission,
  setNotificationSound,
  setSystemNotifications,
  systemNotificationPermission,
  systemNotificationRequesting,
  systemNotificationSupported,
  testNotificationSound,
  testSystemNotification,
} from '../../composables/notifications/notification-settings'
import SettingRow from './SettingRow.vue'

// How this browser calls attention: by sound and by the system's notifications, each with a test.
const { t } = useI18n()
refreshNotificationPermission()

// A failure belongs to the row whose action failed.
const soundFailed = computed(
  () => notificationSettingsError.value === 'settings.notificationSoundFailed',
)
const systemFailed = computed(() => !!notificationSettingsError.value && !soundFailed.value)
const soundStatus = computed(() => {
  if (soundFailed.value) return t(notificationSettingsError.value)
  return notificationSoundSupported.value ? undefined : t('common.unsupportedBrowser')
})
const systemStatus = computed(() => {
  if (systemFailed.value) return t(notificationSettingsError.value)
  if (!systemNotificationSupported.value)
    return t(window.isSecureContext ? 'common.unsupportedBrowser' : 'common.httpsRequired')
  if (systemNotificationPermission.value === 'denied')
    return t('settings.notificationPermissionDenied')
  return undefined
})

const doneOptions = computed(() => [
  { value: 'auto' as const, label: t('settings.notificationDoneAuto') },
  { value: 'long' as const, label: t('settings.notificationDoneLong') },
  { value: 'off' as const, label: t('settings.off') },
])
const testing = ref<'sound' | 'system'>()
const busy = computed(() => !!testing.value || systemNotificationRequesting.value)
let left = false
onScopeDispose(() => (left = true))
const shown = () => !left
async function testSound() {
  testing.value = 'sound'
  await testNotificationSound(shown)
  testing.value = undefined
}
async function testSystem() {
  testing.value = 'system'
  await testSystemNotification(
    t('settings.notificationTestTitle'),
    t('settings.notificationTestBody'),
    shown,
  )
  testing.value = undefined
}
</script>

<template>
  <SettingRow
    class="notification-setting-row"
    :label="t('settings.notificationSound')"
    :status="soundStatus"
    :failed="soundFailed"
  >
    <div class="flex items-center gap-2">
      <UButton
        color="neutral"
        variant="ghost"
        size="xs"
        :loading="testing === 'sound'"
        :disabled="busy || !notificationSoundSupported"
        :aria-label="t('settings.testSound')"
        @click="testSound"
      >
        {{ t('settings.test') }}
      </UButton>
      <USwitch
        :model-value="notificationSoundEnabled"
        :disabled="!notificationSoundSupported"
        :aria-label="t('settings.notificationSound')"
        @update:model-value="setNotificationSound"
      />
    </div>
  </SettingRow>
  <SettingRow
    class="notification-setting-row"
    :label="t('settings.systemNotifications')"
    :status="systemStatus"
    :failed="systemFailed"
  >
    <div class="flex items-center gap-2">
      <UButton
        color="neutral"
        variant="ghost"
        size="xs"
        :loading="testing === 'system'"
        :disabled="
          busy || !systemNotificationSupported || systemNotificationPermission === 'denied'
        "
        :aria-label="t('settings.testSystemNotification')"
        @click="testSystem"
      >
        {{ t('settings.test') }}
      </UButton>
      <USwitch
        :model-value="
          systemNotificationSupported &&
          notificationSystemEnabled &&
          systemNotificationPermission === 'granted'
        "
        :disabled="!systemNotificationSupported"
        :loading="systemNotificationRequesting"
        :aria-label="t('settings.systemNotifications')"
        @update:model-value="setSystemNotifications"
      />
    </div>
  </SettingRow>
  <SettingRow class="notification-setting-row" :label="t('settings.notificationDoneToasts')">
    <SegmentedControl
      v-model="notificationDoneToast"
      :items="doneOptions"
      :label="t('settings.notificationDoneToasts')"
    />
  </SettingRow>
</template>
