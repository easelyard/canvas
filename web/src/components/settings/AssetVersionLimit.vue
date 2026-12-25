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
const { settings } = defineProps<{ settings: GlobalSettings }>()
const { t, n } = useI18n()
const saved = computed(() => settings.assetVersionLimit)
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

const confirmPrune = ({ versions, bytes }: Versions, submit: () => Promise<unknown>) =>
  confirmAction({
    title: t('settings.pruneTitle'),
    description: t('settings.pruneDescription', versions, {
      named: { count: n(versions), size: formatBytes(bytes, n) },
    }),
    danger: true,
    button: t('settings.prune'),
    submit,
  })

/** The limit last asked for, while it is being saved. */
let wanted: number | undefined
/** One save at a time: a click on the switch also ends an edit of the number, and comes after it. */
async function save(limit: number | undefined) {
  if (limit === undefined) return restore()
  const saving = wanted !== undefined
  wanted = limit
  if (saving) return
  let current = saved.value
  try {
    while (wanted !== current) {
      const next: number = wanted
      const lowering = next > 0 && (!current || next < current)
      const removed = lowering ? await beyond(next) : undefined
      if (wanted !== next) continue
      const apply = () => write('/api/settings', 'PATCH', { assetVersionLimit: next })
      if (!removed?.versions) await apply()
      else if (!(await confirmPrune(removed, apply))) return restore()
      current = next
      void measure().catch(() => {})
    }
  } catch (reason) {
    notify.error(reason)
  } finally {
    wanted = undefined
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
