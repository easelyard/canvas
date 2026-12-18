<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import UCheckboxGroup from '@nuxt/ui/components/CheckboxGroup.vue'
import UPagination from '@nuxt/ui/components/Pagination.vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AutomationSessionView } from '../../../../shared/automation'
import { useAssetPage } from '../../composables/files/assets'
import { levels, resourceTitle, saveLevel } from '../../composables/workspace/resource-access'
import { resourceKinds, type ResourceKind } from '../../utils/workspace/automation-resources'
import { notify } from '../../composables/notify'
import { useWorkspaceStore } from '../../stores/workspace'
import UModal from '../CanvasModal.vue'
import SegmentedControl from '../SegmentedControl.vue'
import WindowPickerTree from './WindowPickerTree.vue'

const props = defineProps<{ session: AutomationSessionView }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
const search = ref('')
const selected = ref<string[]>([])
const adding = ref(false)
const kind = ref<ResourceKind>('terminal')
const kinds = computed(() => resourceKinds.map((value) => ({ value, label: resourceTitle(value) })))
const searchLabel = computed(() =>
  t(
    kind.value === 'note'
      ? 'panels.note.search'
      : kind.value === 'canvas'
        ? 'automation.grantDialog.searchCanvases'
        : 'automation.grantDialog.searchTerminals',
  ),
)
const level = ref('read')
const options = computed(() =>
  levels(props.session, kind.value).filter((v) => v.value !== 'default'),
)
const page = ref(1)
const size = 15
const { result, pending, failure } = useAssetPage(() =>
  kind.value === 'asset' ? { page: page.value, size, order: 'updated' } : undefined,
)
watch([kind, () => props.session.preset], () => {
  selected.value = []
  page.value = 1
  search.value = ''
  level.value = kind.value === 'canvas' ? 'view' : 'read'
})
const choices = computed(() => {
  const items =
    kind.value === 'canvas'
      ? workspace.orderedCanvases
      : kind.value === 'asset'
        ? (result.value?.items ?? [])
        : [...workspace.notes.values()].map(({ note }) => ({
            id: note.id,
            name: note.title || t('app.note'),
          }))
  return items
    .filter((item) => item.name.toLowerCase().includes(search.value.trim().toLowerCase()))
    .map((item) => ({ label: item.name, value: item.id }))
})
const existing = computed(
  () =>
    new Set(
      props.session.terminals
        .filter((item) => item.access)
        .map((item) => item.runtimeId + '/' + item.windowId),
    ),
)
async function add() {
  if (adding.value || !selected.value.length) return
  adding.value = true
  try {
    const type = kind.value
    const access = level.value
    for (const key of selected.value) {
      const [runtimeId, , windowId] = key.split('/')
      const target = type === 'terminal' ? { runtimeId: runtimeId!, windowId: windowId! } : key
      await saveLevel(props.session.id, type, target, access)
    }
    emit('close')
  } catch (error) {
    notify.error(error)
  } finally {
    adding.value = false
  }
}
</script>

<template>
  <UModal
    :open="true"
    :title="t('automation.grantDialog.title')"
    :dismissible="!adding"
    :ui="{ content: '[--dialog-width:32rem]' }"
    @update:open="
      (v) => {
        if (!v) emit('close')
      }
    "
  >
    <template #body>
      <div class="grid min-h-0 gap-3" :inert="adding || undefined">
        <SegmentedControl v-model="kind" :items="kinds" :label="t('automation.targets')" />
        <UInput
          v-if="kind !== 'asset'"
          v-model="search"
          icon="i-lucide-search"
          size="sm"
          class="w-full"
          :aria-label="searchLabel"
          :placeholder="searchLabel"
        />
        <WindowPickerTree
          v-if="kind === 'terminal'"
          v-model:selected="selected"
          :fresh="workspace.freshStatuses"
          :connections="workspace.connections"
          :runtimes="workspace.runtimes"
          :resources="workspace.resources"
          :query="search"
          :existing="existing"
        />
        <template v-else>
          <UCheckboxGroup
            v-if="choices.length"
            v-model="selected"
            :items="choices"
            class="max-h-[45vh] overflow-auto p-1 [overflow-wrap:anywhere]"
          />
          <p v-else class="text-sm text-muted">
            {{ failure || t(pending ? 'common.loading' : 'automation.grantDialog.none') }}
          </p>
          <UPagination
            v-if="result && result.total > size"
            v-model:page="page"
            :total="result.total"
            :items-per-page="size"
            size="sm"
          />
        </template>
      </div>
    </template>
    <template #footer>
      <div class="min-w-0 flex-1" :inert="adding || undefined">
        <SegmentedControl
          v-model="level"
          :items="options"
          :label="t('automation.terminalAccess')"
          class="w-fit max-w-full"
        />
      </div>
      <UButton color="neutral" variant="outline" :disabled="adding" @click="emit('close')">
        {{ t('common.cancel') }}
      </UButton>
      <UButton
        :disabled="!selected.length"
        :loading="adding"
        :label="t('automation.grantDialog.add')"
        @click="add"
      />
    </template>
  </UModal>
</template>
