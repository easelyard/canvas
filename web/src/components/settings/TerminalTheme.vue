<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { GlobalSettings } from '../../../../shared/settings'
import { write } from '../../api/api'
import { notify } from '../../composables/notify'
import { uiLocale } from '../../plugins/i18n'
import SegmentedControl from '../SegmentedControl.vue'
import SettingRow from './SettingRow.vue'

// The background every terminal is drawn on, whatever theme the page has.
const { settings } = defineProps<{ settings: GlobalSettings }>()
const { t } = useI18n()
const themes = computed(() =>
  (['light', 'dark'] as const).map((value) => ({
    value,
    label: uiLocale.value.messages.colorMode[value],
  })),
)
function save(terminalTheme: GlobalSettings['terminalTheme']) {
  if (terminalTheme !== settings.terminalTheme)
    void write('/api/settings', 'PATCH', { terminalTheme }).catch(notify.error)
}
</script>

<template>
  <SettingRow :label="t('settings.theme')">
    <SegmentedControl
      :model-value="settings.terminalTheme"
      :items="themes"
      :label="t('settings.theme')"
      @update:model-value="save"
    />
  </SettingRow>
</template>
