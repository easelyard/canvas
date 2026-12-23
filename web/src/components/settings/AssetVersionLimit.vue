<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { settingsField } from '../../utils/settings/settings-field'
import { useI18n } from 'vue-i18n'
import UFormField from '@nuxt/ui/components/FormField.vue'
import USwitch from '@nuxt/ui/components/Switch.vue'
import SettingNumber from './SettingNumber.vue'
import { DEFAULT_ASSET_VERSION_LIMIT, type GlobalSettings } from '../../../../shared/settings'
import { api } from '../../api/api'
import { useWorkspaceStore } from '../../stores/workspace'
import { confirmAction } from '../../composables/workspace/dialogs'
import { notify } from '../../composables/notify'
import { formatBytes } from '../../utils/files/bytes'

// How many versions each Asset file keeps, for the whole instance; off keeps every version.
const { t, n } = useI18n()
const workspace = useWorkspaceStore()
const saved = computed(() => workspace.settings?.assetVersionLimit ?? 0)
// Switching the limit off keeps the last number; a new saved limit replaces the draft.
const draft = ref<number | undefined>(saved.value || DEFAULT_ASSET_VERSION_LIMIT)
watch(saved, (value) => {
  if (value) draft.value = value
})
/** What the old versions hold beyond each file's current one. */
const history = ref<number>()
async function measure() {
  history.value = (await api<{ bytes: number }>('/api/settings/asset-prune?limit=1')).bytes
}
void measure().catch(() => {})

let saving = false
async function save(limit: number | undefined) {
  if (limit === undefined) {
    draft.value = saved.value || DEFAULT_ASSET_VERSION_LIMIT
    return
  }
  if (saving || limit === saved.value) return
  saving = true
  const lowering = limit > 0 && (saved.value === 0 || limit < saved.value)
  const apply = () =>
    api<GlobalSettings>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ assetVersionLimit: limit }),
    }).then(() => measure())
  try {
    const removed = lowering
      ? await api<{ versions: number; bytes: number }>(`/api/settings/asset-prune?limit=${limit}`)
      : { versions: 0, bytes: 0 }
    if (!removed.versions) return void (await apply())
    const done = await confirmAction({
      title: t('settings.pruneTitle'),
      description: t('settings.pruneDescription', removed.versions, {
        named: { count: n(removed.versions), size: formatBytes(removed.bytes, n) },
      }),
      danger: true,
      button: t('settings.prune'),
      submit: apply,
    })
    if (!done) draft.value = saved.value || DEFAULT_ASSET_VERSION_LIMIT
  } catch (reason) {
    notify.error(reason)
  } finally {
    saving = false
  }
}
</script>

<template>
  <UFormField :label="t('settings.assetVersions')" orientation="horizontal" :ui="settingsField">
    <template v-if="history" #description>
      <span class="tabular-nums">
        {{ t('settings.oldVersions', { size: formatBytes(history, n) }) }}
      </span>
    </template>
    <div class="flex items-center gap-2">
      <SettingNumber
        v-if="saved"
        v-model="draft"
        :min="1"
        :max="1000"
        :label="t('settings.assetVersions')"
        @blur="save(draft)"
      />
      <USwitch
        :model-value="saved > 0"
        :aria-label="t('settings.assetVersions')"
        @update:model-value="(on) => save(on ? draft : 0)"
      />
    </div>
  </UFormField>
</template>
