<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import ErrorAlert from '../ErrorAlert.vue'
import UModal from '../CanvasModal.vue'
import WindowPickerTree from '../workspace/WindowPickerTree.vue'
import type { AssetView } from '../../../../shared/assets'
import { updateAsset } from '../../composables/files/assets'
import { useWorkspaceStore } from '../../stores/workspace'
import { useSubmit } from '../../composables/submit'

// Which Runtime or window an Asset belongs to, chosen in the shared window tree.
const props = defineProps<{ asset: AssetView }>()
const emit = defineEmits<{ close: [saved?: boolean] }>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
const search = ref('')
// An Asset still names a terminal that closed, which is no longer a choice.
const { terminalId = '', runtimeId = '' } = props.asset
const selected = ref([workspace.terminalFor(terminalId) ? terminalId : runtimeId])
const { busy, error, run } = useSubmit()
async function submit() {
  const [target] = selected.value
  const owner = workspace.terminalFor(target)
  const association = owner
    ? { runtimeId: owner.runtimeId, terminalId: target }
    : target
      ? { runtimeId: target }
      : null
  const saved = await run(() => updateAsset(props.asset, { association }))
  if (saved) emit('close', true)
}
</script>

<template>
  <UModal
    :open="true"
    :title="t('assets.changeOwner')"
    :description="asset.name"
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
          :query="search"
          :single="{ none: t('assets.unlinked') }"
        />
        <ErrorAlert :message="error" />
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
