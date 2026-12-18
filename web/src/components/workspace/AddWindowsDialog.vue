<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UModal from '../CanvasModal.vue'
import UAlert from '@nuxt/ui/components/Alert.vue'
import FeatureFailure from '../FeatureFailure.vue'
import FeatureSkeleton from '../FeatureSkeleton.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UForm from '@nuxt/ui/components/Form.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import WindowPickerTree from './WindowPickerTree.vue'
import { segment, write } from '../../api/api'
import { notify } from '../../composables/notify'
import { useSubmit } from '../../composables/use-submit'
import { useWorkspaceStore, windowKey } from '../../stores/workspace'
import { placeTerminalNodes } from '../../utils/workspace/canvas-membership'
import { isTerminalNode, type Canvas } from '../../api/types'

// Picks windows for the canvas being shown: the membership direction is the card's own ("Canvases"),
// so this picker never asks where they go. Closes with that canvas's id.
const props = defineProps<{ canvas: Canvas }>()
const emit = defineEmits<{ close: [canvasId?: string] }>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
// Opened before anything read the connections, the picker has nothing to show: it asks for them.
if (!workspace.resourcesLoaded) void workspace.refresh()
const formId = useId()
const { busy, error, run } = useSubmit()
const search = ref('')
const selected = ref<string[]>([])
/** What the canvas already shows; picking it again changes nothing. */
const existing = computed(() => new Set(props.canvas.nodes.filter(isTerminalNode).map(windowKey)))
const chosen = computed(() =>
  workspace.allWindows.filter(
    (item) =>
      selected.value.includes(item.key) &&
      !existing.value.has(`${item.runtimeId}/${item.window.id}`),
  ),
)
// A window that closed, or that the canvas already shows, leaves the selection.
watch(chosen, (items) => {
  if (items.length !== selected.value.length) selected.value = items.map((item) => item.key)
})
async function submit() {
  if (!chosen.value.length) return
  const added = await run(async () => {
    const refs = chosen.value.map((item) => ({
      runtimeId: item.runtimeId,
      spaceId: item.space.id,
      windowId: item.window.id,
    }))
    const nodes = placeTerminalNodes(
      props.canvas,
      refs,
      (item) => workspace.windowSize(item),
      (item) => workspace.resourceFor(item).window!.terminalId!,
    )
    await write(`/api/canvases/${segment(props.canvas.id)}/nodes`, 'POST', { nodes })
    await workspace.sync()
  })
  if (!added) return
  notify.success(t('app.addedToCanvas', { name: props.canvas.name }))
  emit('close', props.canvas.id)
}
// Enter in the search only filters; the footer action adds the selection. IME commits pass through.
function keepSearching(event: KeyboardEvent) {
  if (!event.isComposing) event.preventDefault()
}
</script>

<template>
  <UModal
    :title="t('app.addWindows')"
    :dismissible="!busy"
    :close="{ disabled: busy }"
    :ui="{ content: 'add-modal [--dialog-width:36rem]' }"
  >
    <template #body>
      <UForm :id="formId" :disabled="busy" class="flex flex-col gap-4" @submit="submit">
        <UInput
          v-model="search"
          icon="i-lucide-search"
          :aria-label="t('app.searchWindows')"
          :placeholder="t('app.searchPlaceholder')"
          class="w-full"
          @keydown.enter="keepSearching"
        />
        <FeatureSkeleton
          v-if="!workspace.discovered && !workspace.loadFailure"
          variant="row"
          :rows="4"
          raised
        />
        <FeatureFailure
          v-else-if="!workspace.discovered"
          :message="t('app.loadFailed')"
          @retry="workspace.refresh()"
        />
        <WindowPickerTree
          v-if="workspace.resourcesLoaded"
          v-model:selected="selected"
          :fresh="workspace.freshStatuses"
          :connections="workspace.connections"
          :runtimes="workspace.runtimes"
          :resources="workspace.resources"
          :query="search"
          :existing="existing"
        />
        <UAlert
          v-if="error"
          color="error"
          variant="subtle"
          :title="error"
          role="alert"
          class="[overflow-wrap:anywhere]"
        />
      </UForm>
    </template>
    <template #footer>
      <span class="min-w-0 flex-1 truncate text-xs text-muted">
        {{ t('app.selectedWindows', chosen.length) }}
      </span>
      <UButton color="neutral" variant="outline" :disabled="busy" @click="emit('close')">
        {{ t('common.cancel') }}
      </UButton>
      <UButton type="submit" :form="formId" :loading="busy" :disabled="!chosen.length">
        {{ t('app.addToCanvas') }}
      </UButton>
    </template>
  </UModal>
</template>
