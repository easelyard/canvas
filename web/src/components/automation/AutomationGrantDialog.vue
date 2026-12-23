<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import UCheckboxGroup from '@nuxt/ui/components/CheckboxGroup.vue'
import UPagination from '@nuxt/ui/components/Pagination.vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AutomationSessionView } from '../../../../shared/automation'
import { useAssetPage } from '../../composables/files/assets'
import { levels, objectTitle, saveLevel } from '../../composables/automation/object-access'
import { objectKinds, type ObjectKind } from '../../../../shared/operations'
import { useSubmit } from '../../composables/submit'
import { useWorkspaceStore } from '../../stores/workspace'
import UModal from '../CanvasModal.vue'
import ErrorAlert from '../ErrorAlert.vue'
import FeatureFailure from '../feature/FeatureFailure.vue'
import SegmentedControl from '../SegmentedControl.vue'
import WindowPickerTree from '../workspace/WindowPickerTree.vue'

const props = defineProps<{ session: AutomationSessionView }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
const search = ref('')
const selected = ref<string[]>([])
const { busy, error, run } = useSubmit()
const kind = ref<ObjectKind>('terminal')
const kinds = computed(() => objectKinds.map((value) => ({ value, label: objectTitle(value) })))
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
const { result, pending, failure, refresh } = useAssetPage(() =>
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
    new Set(props.session.terminals.filter((item) => item.access).map((item) => item.terminalId)),
)
async function add() {
  if (!selected.value.length) return
  const type = kind.value
  const access = level.value
  const saved = await run(async () => {
    for (const id of selected.value) await saveLevel(props.session.id, type, id, access)
  })
  if (saved) emit('close')
}
</script>

<template>
  <UModal
    :open="true"
    :title="t('automation.grantDialog.title')"
    :dismissible="!busy"
    :close="{ disabled: busy }"
    :ui="{ content: '[--dialog-width:32rem]' }"
    @update:open="
      (v) => {
        if (!v) emit('close')
      }
    "
  >
    <template #body>
      <div class="grid min-h-0 gap-3" :inert="busy || undefined">
        <SegmentedControl v-model="kind" :items="kinds" :label="t('automation.objects')" />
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
          :query="search"
          :existing="existing"
        />
        <template v-else>
          <FeatureFailure v-if="failure" :error="failure" @retry="refresh" />
          <UCheckboxGroup
            v-if="choices.length"
            v-model="selected"
            :items="choices"
            class="max-h-[45vh] overflow-auto p-1 [overflow-wrap:anywhere]"
          />
          <p v-else-if="!failure" class="text-sm text-muted">
            {{ t(pending ? 'common.loading' : 'automation.grantDialog.none') }}
          </p>
          <UPagination
            v-if="result && result.total > size"
            v-model:page="page"
            :total="result.total"
            :items-per-page="size"
            size="sm"
          />
        </template>
        <ErrorAlert :message="error" />
      </div>
    </template>
    <template #footer>
      <div class="min-w-0 flex-1" :inert="busy || undefined">
        <SegmentedControl
          v-model="level"
          :items="options"
          :label="t('automation.terminalAccess')"
          class="w-fit max-w-full"
        />
      </div>
      <UButton color="neutral" variant="outline" :disabled="busy" @click="emit('close')">
        {{ t('common.cancel') }}
      </UButton>
      <UButton
        :disabled="!selected.length"
        :loading="busy"
        :label="t('automation.grantDialog.add')"
        @click="add"
      />
    </template>
  </UModal>
</template>
