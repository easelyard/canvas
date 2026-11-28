<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue'
import UAlert from '@nuxt/ui/components/Alert.vue'
import UModal from '../CanvasModal.vue'
import type { AssetView } from '../../../../shared/assets'
import { assetTitle } from '../../../../shared/assets'
import { useWorkspaceStore } from '../../stores/workspace'
import { updateAsset } from '../../composables/files/assets'
import { useSubmit } from '../../composables/use-submit'

// Which terminal an Asset belongs to: any window of any connection, a connection alone, or none.
const props = defineProps<{ asset: AssetView }>()
const emit = defineEmits<{ close: [saved?: boolean] }>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
const NONE = ''
const source = ref(props.asset.sourceId ?? NONE)
const window = ref(props.asset.windowId ?? NONE)
const sources = computed(() => [
  { label: t('assets.noOwner'), value: NONE },
  ...(workspace.state?.sources ?? []).map((item) => ({ label: item.name, value: item.id })),
])
const windows = computed(() => {
  const resource = workspace.resources.find((item) => item.id === source.value)
  const listed = (resource?.spaces ?? []).flatMap((space) =>
    space.windows.map((item) => ({ label: `${space.name} › ${item.name}`, value: item.id })),
  )
  // A terminal that is closed now stays selectable while it is still the Asset's own.
  if (
    source.value === props.asset.sourceId &&
    props.asset.windowId &&
    !listed.some((item) => item.value === props.asset.windowId)
  )
    listed.unshift({ label: props.asset.windowId, value: props.asset.windowId })
  return [{ label: t('assets.connectionOnly'), value: NONE }, ...listed]
})
function chooseSource(value: string) {
  source.value = value
  window.value = NONE
}
const { busy, error, run } = useSubmit()
async function submit() {
  const saved = await run(() =>
    updateAsset(props.asset, {
      association: source.value
        ? { sourceId: source.value, ...(window.value ? { windowId: window.value } : {}) }
        : null,
    }),
  )
  if (saved) emit('close', true)
}
</script>

<template>
  <UModal
    :open="true"
    :title="t('assets.changeOwner')"
    :description="assetTitle(asset)"
    :ui="{ content: '[--dialog-width:28rem]' }"
    @update:open="(value) => value || emit('close')"
  >
    <template #body>
      <form id="asset-owner" class="grid gap-3" @submit.prevent="submit">
        <UFormField :label="t('app.connections')">
          <USelectMenu
            :model-value="source"
            :items="sources"
            value-key="value"
            class="w-full"
            @update:model-value="chooseSource"
          />
        </UFormField>
        <UFormField v-if="source" :label="t('assets.owner')">
          <USelectMenu v-model="window" :items="windows" value-key="value" class="w-full" />
        </UFormField>
        <UAlert v-if="error" color="error" variant="subtle" :description="error" />
      </form>
    </template>
    <template #footer>
      <UButton
        color="neutral"
        variant="outline"
        :label="t('common.cancel')"
        @click="emit('close')"
      />
      <UButton type="submit" form="asset-owner" :loading="busy" :label="t('common.save')" />
    </template>
  </UModal>
</template>
