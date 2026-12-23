<script setup lang="ts">
import { computed, shallowRef, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import type { GlobalSettings } from '../../../../shared/settings'
import { useViewStore } from '../../stores/view'
import InstallCommand from '../InstallCommand.vue'
import AssetVersionLimit from './AssetVersionLimit.vue'
import AutomationSettings from './AutomationSettings.vue'
import CliDefaults from './CliDefaults.vue'
import ContentFontDialog from './ContentFontDialog.vue'
import DeviceHistorySettings from './DeviceHistorySettings.vue'
import RecordingLimits from './RecordingLimits.vue'
import SettingRow from './SettingRow.vue'
import SettingsGroupDialog from './SettingsGroupDialog.vue'
import TerminalTheme from './TerminalTheme.vue'

// The settings every device of this instance shares, each group in a dialog of its own.
defineProps<{ settings: GlobalSettings }>()
const { t } = useI18n()
const view = useViewStore()
interface Group {
  label: string
  /** The group's rows, given the instance's settings. The content font has its own dialog instead. */
  fields?: Component
  /** What the dialog's footer offers beside Done. */
  actions?: Component
}
const contentFont: Group = { label: 'settings.contentFont' }
const groups: Group[] = [
  contentFont,
  { label: 'settings.terminal', fields: TerminalTheme },
  { label: 'assets.title', fields: AssetVersionLimit },
  { label: 'settings.recording', fields: RecordingLimits },
  { label: 'settings.cli', fields: CliDefaults, actions: InstallCommand },
  { label: 'automation.title', fields: AutomationSettings },
  { label: 'devices.title', fields: DeviceHistorySettings },
]
const shown = computed(() =>
  groups.filter(
    ({ fields }) => fields !== AutomationSettings || view.features.includes('automation'),
  ),
)
const open = shallowRef<Group>()
</script>

<template>
  <section class="settings-section grid grid-cols-1 gap-3">
    <SettingRow v-for="group in shown" :key="group.label" :label="t(group.label)">
      <UButton color="neutral" variant="outline" size="sm" @click="open = group">
        {{ t('common.open') }}
      </UButton>
    </SettingRow>
  </section>
  <ContentFontDialog v-if="open === contentFont" @close="open = undefined" />
  <SettingsGroupDialog v-else-if="open" :title="t(open.label)" @close="open = undefined">
    <component :is="open.fields" :settings="settings" />
    <template v-if="open.actions" #actions><component :is="open.actions" /></template>
  </SettingsGroupDialog>
</template>
