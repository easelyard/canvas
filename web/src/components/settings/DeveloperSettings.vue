<script setup lang="ts">
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import USwitch from '@nuxt/ui/components/Switch.vue'
import {
  developerMode,
  interactiveWidget,
  viewportFit,
  viewportReloadRequired,
} from '../../composables/developer-mode'
import {
  clearDiagnosticLog,
  diagnosticLog,
  diagnosticLogStatus,
  downloadDiagnosticLog,
  refreshDiagnosticLogStatus,
} from '../../composables/diagnostic-log'
import { contentFontSaving } from '../../composables/settings/content-font-editor'
import SettingRow from './SettingRow.vue'
import SettingSelect from './SettingSelect.vue'

// Developer mode and what it offers: the page's viewport policy and the diagnostic log.
const { t, n, d } = useI18n()
const verbatim = <T extends string>(...values: T[]) =>
  values.map((value) => ({ value, label: value }))
const viewportFits = verbatim('cover', 'contain')
const interactiveWidgets = verbatim('resizes-content', 'resizes-visual', 'overlays-content')

watch(
  diagnosticLog,
  (on) => {
    if (on) void refreshDiagnosticLogStatus()
  },
  { immediate: true },
)
/** The stored log's size and the span of time it covers. */
const logSummary = computed(() => {
  const status = diagnosticLogStatus.value
  if (!status || !diagnosticLog.value) return undefined
  const size =
    status.bytes < 1024 * 1024
      ? `${n(Math.ceil(status.bytes / 1024))} KB`
      : `${n(status.bytes / 1024 / 1024, { maximumFractionDigits: 1 })} MB`
  const time = (epoch: number) => d(epoch, { timeStyle: 'short' })
  return status.from && status.to ? `${size} · ${time(status.from)}–${time(status.to)}` : size
})
const reload = () => window.location.reload()
</script>

<template>
  <SettingRow :label="t('settings.developerMode')">
    <USwitch v-model="developerMode" :aria-label="t('settings.developerMode')" />
  </SettingRow>
  <template v-if="developerMode">
    <SettingSelect v-model="viewportFit" label="viewport-fit" code :items="viewportFits" />
    <SettingSelect
      v-model="interactiveWidget"
      label="interactive-widget"
      code
      :items="interactiveWidgets"
    />
    <SettingRow :label="t('settings.diagnosticLog')" :description="logSummary">
      <div class="flex items-center gap-2">
        <template v-if="diagnosticLog">
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            icon="i-lucide-download"
            :label="t('settings.downloadLog')"
            @click="downloadDiagnosticLog()"
          />
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            icon="i-lucide-trash-2"
            :label="t('settings.clearLog')"
            @click="clearDiagnosticLog()"
          />
        </template>
        <USwitch v-model="diagnosticLog" :aria-label="t('settings.diagnosticLog')" />
      </div>
    </SettingRow>
  </template>
  <SettingRow
    v-if="developerMode || viewportReloadRequired"
    :label="t('settings.reload')"
    :status="viewportReloadRequired ? t('settings.reloadRequired') : undefined"
  >
    <UButton
      color="neutral"
      variant="outline"
      size="sm"
      :disabled="contentFontSaving"
      :title="contentFontSaving ? t('settings.finishFont') : undefined"
      @click="reload"
    >
      {{ t('settings.reloadAction') }}
    </UButton>
  </SettingRow>
</template>
