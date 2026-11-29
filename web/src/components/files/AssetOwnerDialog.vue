<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import UAlert from '@nuxt/ui/components/Alert.vue'
import UModal from '../CanvasModal.vue'
import WindowPickerTree from '../workspace/WindowPickerTree.vue'
import type { AssetView } from '../../../../shared/assets'
import { assetLabel } from '../../composables/files/assets'
import { useWorkspaceStore } from '../../stores/workspace'
import { updateAsset } from '../../composables/files/assets'
import { useSubmit } from '../../composables/use-submit'

// Which terminal an Asset belongs to, chosen in the same tree as Add windows, one row at a time:
// no terminal, a connection alone, or a terminal of it.
const props = defineProps<{ asset: AssetView }>()
const emit = defineEmits<{ close: [saved?: boolean] }>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
const search = ref('')
const choice = ref(
  props.asset.sourceId
    ? props.asset.windowId
      ? `${props.asset.sourceId}/${props.asset.windowId}`
      : props.asset.sourceId
    : '',
)
const selected = computed({
  get: () => [choice.value],
  set: (value: string[]) => {
    choice.value = value[0] ?? ''
  },
})
const { busy, error, run } = useSubmit()
async function submit() {
  const [sourceId, windowId] = choice.value.split('/')
  const saved = await run(() =>
    updateAsset(props.asset, {
      association: sourceId ? { sourceId, ...(windowId ? { windowId } : {}) } : null,
    }),
  )
  if (saved) emit('close', true)
}
</script>

<template>
  <UModal
    :open="true"
    :title="t('assets.changeOwner')"
    :description="assetLabel(asset)"
    :ui="{ content: '[--dialog-width:36rem]' }"
    @update:open="(value) => value || emit('close')"
  >
    <template #body>
      <form id="asset-owner" class="flex flex-col gap-4" @submit.prevent="submit">
        <UInput
          v-model="search"
          icon="i-lucide-search"
          :aria-label="t('app.searchWindows')"
          :placeholder="t('app.searchPlaceholder')"
          class="w-full"
          @keydown.enter.prevent
        />
        <WindowPickerTree
          v-model:selected="selected"
          :sources="workspace.sources"
          :resources="workspace.resources"
          :query="search"
          :fresh="workspace.freshStatuses"
          :single="{ none: t('assets.unlinked') }"
        />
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
