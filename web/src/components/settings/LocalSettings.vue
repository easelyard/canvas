<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UColorModeSelect from '@nuxt/ui/components/color-mode/ColorModeSelect.vue'
import USeparator from '@nuxt/ui/components/Separator.vue'
import { inputMode } from '../../composables/mobile-layout'
import { uiScale, uiScaleLimits } from '../../composables/ui-scale'
import { useViewStore } from '../../stores/view'
import { settingsSelect, settingsSeparator } from '../../utils/settings/settings-field'
import LanguageSelect from '../LanguageSelect.vue'
import TerminalSettingsDialog from '../terminal/TerminalSettingsDialog.vue'
import ZoomStepper from '../ZoomStepper.vue'
import CutoutSettings from './CutoutSettings.vue'
import DeveloperSettings from './DeveloperSettings.vue'
import FeaturesDialog from './FeaturesDialog.vue'
import KeepAwakeSetting from './KeepAwakeSetting.vue'
import NotificationSettings from './NotificationSettings.vue'
import PwaControls from './PwaControls.vue'
import SettingRow from './SettingRow.vue'
import SettingSelect from './SettingSelect.vue'

// The settings that belong to this browser. A separator is the only divider between sections.
defineProps<{ cutout: boolean }>()
const { t } = useI18n()
const view = useViewStore()
const dialog = ref<'terminal' | 'features'>()
const micaOptions = computed(() => [
  { value: 'off' as const, label: t('settings.off') },
  { value: 'subtle' as const, label: t('settings.micaSubtle') },
  { value: 'standard' as const, label: t('settings.micaStandard') },
])
const inputModes = computed(() => [
  { value: 'auto' as const, label: t('settings.inputAuto') },
  { value: 'touch' as const, label: t('settings.inputTouch') },
  { value: 'keyboard' as const, label: t('settings.inputKeyboard') },
])
const mac = /Mac/.test(navigator.platform)
const panModifiers = computed(() => [
  { value: 'alt' as const, label: mac ? 'Option' : 'Alt' },
  { value: 'ctrl-alt' as const, label: mac ? 'Control + Option' : 'Ctrl + Alt' },
  { value: 'off' as const, label: t('settings.off') },
])
</script>

<template>
  <div class="@container">
    <section class="settings-section grid grid-cols-1 gap-3">
      <SettingRow :label="t('common.language')">
        <LanguageSelect v-bind="settingsSelect" />
      </SettingRow>
      <SettingRow :label="t('settings.theme')">
        <UColorModeSelect
          v-bind="settingsSelect"
          :ui="{ ...settingsSelect.ui, leading: 'hidden', base: 'ps-2.5' }"
          :aria-label="t('settings.theme')"
        />
      </SettingRow>
      <SettingSelect v-model="view.mica" :label="t('settings.mica')" :items="micaOptions" />
      <SettingSelect v-model="inputMode" :label="t('settings.inputMode')" :items="inputModes" />
      <SettingSelect
        v-model="view.panModifier"
        :label="t('settings.panModifier')"
        :items="panModifiers"
      />
      <SettingRow :label="t('settings.uiScale')">
        <ZoomStepper
          v-model="uiScale"
          :range="uiScaleLimits"
          :label="t('settings.uiScale')"
          @reset="uiScale = 100"
        />
      </SettingRow>
      <SettingRow :label="t('terminal.settings.defaults')">
        <UButton color="neutral" variant="outline" size="sm" @click="dialog = 'terminal'">
          {{ t('common.open') }}
        </UButton>
      </SettingRow>
      <SettingRow :label="t('settings.features')">
        <UButton color="neutral" variant="outline" size="sm" @click="dialog = 'features'">
          {{ t('common.open') }}
        </UButton>
      </SettingRow>
    </section>
    <template v-if="cutout">
      <USeparator :label="t('settings.cutout')" :ui="settingsSeparator" class="my-5" />
      <section class="settings-section grid grid-cols-1 gap-3" :aria-label="t('settings.cutout')">
        <CutoutSettings />
      </section>
    </template>
    <USeparator :label="t('settings.notifications')" :ui="settingsSeparator" class="my-5" />
    <section
      class="settings-section grid grid-cols-1 gap-3"
      :aria-label="t('settings.notifications')"
    >
      <NotificationSettings />
    </section>
    <USeparator class="my-5" />
    <section class="settings-section grid grid-cols-1 gap-3">
      <KeepAwakeSetting />
      <PwaControls />
    </section>
    <USeparator class="my-5" />
    <section class="settings-section grid grid-cols-1 gap-3">
      <DeveloperSettings />
    </section>
  </div>
  <TerminalSettingsDialog :open="dialog === 'terminal'" defaults-mode @close="dialog = undefined" />
  <FeaturesDialog v-if="dialog === 'features'" @close="dialog = undefined" />
</template>
