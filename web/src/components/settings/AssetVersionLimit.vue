<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import USwitch from '@nuxt/ui/components/Switch.vue'
import { DEFAULT_ASSET_VERSION_LIMIT, type GlobalSettings } from '../../../../shared/settings'
import { api, write } from '../../api/api'
import { confirmAction } from '../../composables/dialogs'
import { notify } from '../../composables/notify'
import { formatBytes } from '../../utils/files/bytes'
import SettingNumber from './SettingNumber.vue'
import SettingRow from './SettingRow.vue'

// How many versions each Asset file keeps, for the whole instance; off keeps every version.
const props = defineProps<{ settings: GlobalSettings }>()
const { t, n } = useI18n()
const saved = computed(() => props.settings.assetVersionLimit)
// Switching the limit off keeps the last number; a new saved limit replaces the draft.
const draft = ref<number>()
function restore() {
  draft.value = saved.value || DEFAULT_ASSET_VERSION_LIMIT
}
restore()
watch(saved, (value) => {
  if (value) restore()
})

interface Versions {
  versions: number
  bytes: number
}
/** The versions beyond the newest `limit` of each file. */
const beyond = (limit: number) => api<Versions>(`/api/settings/asset-prune?limit=${limit}`)
/** What the old versions hold beyond each file's current one. */
const history = ref(0)
async function measure() {
  history.value = (await beyond(1)).bytes
}
void measure().catch(() => {})

let saving = false
async function save(limit: number | undefined) {
  if (limit === undefined) return restore()
  if (saving || limit === saved.value) return
  saving = true
  const apply = async () => {
    await write('/api/settings', 'PATCH', { assetVersionLimit: limit })
    await measure()
  }
  try {
    const lowering = limit > 0 && (!saved.value || limit < saved.value)
    const removed = lowering ? await beyond(limit) : undefined
    if (!removed?.versions) return await apply()
    const done = await confirmAction({
      title: t('settings.pruneTitle'),
      description: t('settings.pruneDescription', removed.versions, {
        named: { count: n(removed.versions), size: formatBytes(removed.bytes, n) },
      }),
      danger: true,
      button: t('settings.prune'),
      submit: apply,
    })
    if (!done) restore()
  } catch (reason) {
    notify.error(reason)
  } finally {
    saving = false
  }
}
</script>

<template>
  <SettingRow
    :label="t('settings.assetVersions')"
    :description="
      history ? t('settings.oldVersions', { size: formatBytes(history, n) }) : undefined
    "
  >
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
  </SettingRow>
</template>
