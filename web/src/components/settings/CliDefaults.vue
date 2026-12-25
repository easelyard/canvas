<script setup lang="ts">
import type { CliSettings, GlobalSettings } from '../../../../shared/settings'
import { write } from '../../api/api'
import { notify } from '../../composables/notify'
import CliSettingsFields from './CliSettingsFields.vue'

// What every connection's CLI may do unless it says otherwise. Only the field changed is sent, so
// devices changing different ones never undo each other.
const { settings } = defineProps<{ settings: GlobalSettings }>()
function save(next: Partial<CliSettings>) {
  const changed = Object.entries(next).filter(
    ([key, value]) => settings.cli[key as keyof CliSettings] !== value,
  )
  if (changed.length)
    void write('/api/settings', 'PATCH', { cli: Object.fromEntries(changed) }).catch(notify.error)
}
</script>

<template>
  <CliSettingsFields :model-value="settings.cli" @update:model-value="save" />
</template>
