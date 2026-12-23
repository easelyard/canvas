<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import {
  canInstall,
  canCheckUpdate,
  updateAvailable,
  updateCheck,
  pwaBusy,
  pwaFailure,
  checkPwaUpdates,
  installPwa,
  applyPwaUpdate,
} from '../../plugins/pwa'
import { contentFontSaving } from '../../composables/settings/content-font-editor'
import SettingRow from './SettingRow.vue'

// One Settings row: the app's install/update state, with its actions on the right.
const { t } = useI18n()
const status = computed(() =>
  pwaFailure.value
    ? t('settings.pwaFailed')
    : updateAvailable.value
      ? undefined
      : updateCheck.value === 'failed'
        ? t('settings.checkUpdateFailed')
        : updateCheck.value === 'current'
          ? t('settings.noUpdate')
          : undefined,
)
const failed = computed(
  () => pwaFailure.value || (updateCheck.value === 'failed' && !updateAvailable.value),
)
</script>

<template>
  <SettingRow
    v-if="canInstall || canCheckUpdate || updateAvailable"
    class="pwa-settings"
    :label="t('settings.app')"
    :status="status"
    :failed="failed"
  >
    <div class="flex items-center gap-2">
      <UButton
        v-if="canInstall"
        color="neutral"
        variant="outline"
        size="sm"
        :loading="pwaBusy"
        @click="installPwa"
      >
        {{ t('settings.installApp') }}
      </UButton>
      <UButton
        v-if="updateAvailable"
        color="primary"
        variant="soft"
        size="sm"
        :loading="pwaBusy"
        :disabled="contentFontSaving"
        @click="applyPwaUpdate"
      >
        {{ t('settings.updateApp') }}
      </UButton>
      <UButton
        v-else-if="canCheckUpdate"
        color="neutral"
        variant="outline"
        size="sm"
        :loading="updateCheck === 'checking'"
        :disabled="pwaBusy || updateCheck === 'checking'"
        @click="checkPwaUpdates"
      >
        {{ t(updateCheck === 'checking' ? 'settings.checkingUpdate' : 'settings.checkUpdate') }}
      </UButton>
    </div>
  </SettingRow>
</template>
