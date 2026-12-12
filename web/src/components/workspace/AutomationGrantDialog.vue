<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AutomationSessionView } from '../../../../shared/automation'
import { setTerminalAccess } from '../../composables/workspace/automation'
import { useWorkspaceStore } from '../../stores/workspace'
import UModal from '../CanvasModal.vue'
import SegmentedControl from '../SegmentedControl.vue'
import WindowPickerTree from './WindowPickerTree.vue'

// Add a terminal to a session: the window picker as everywhere, and reading granted to what is
// chosen. Taking one over is a level its card changes in place, so this grants the least.
const props = defineProps<{ session: AutomationSessionView }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
const search = ref('')
const selected = ref<string[]>([])
const adding = ref(false)
/** What the chosen terminals are granted; taking one over stays a level a card changes. */
const level = ref<'read' | 'take'>('read')
const levels = computed(() => [
  { value: 'read', label: t('automation.terminalAccessRead') },
  { value: 'take', label: t('automation.terminalAccessTake') },
])
/** What the session already has, whichever level: picking it again changes nothing. */
const existing = computed(
  () =>
    new Set(
      props.session.terminals
        .filter((item) => item.access)
        .map((item) => `${item.runtimeId}/${item.windowId}`),
    ),
)
async function add() {
  if (adding.value || !selected.value.length) return
  adding.value = true
  try {
    for (const key of selected.value) {
      const [runtimeId, , windowId] = key.split('/')
      if (runtimeId && windowId)
        await setTerminalAccess(props.session.id, { runtimeId, windowId }, level.value)
    }
    emit('close')
  } finally {
    adding.value = false
  }
}
</script>

<template>
  <UModal
    :open="true"
    :title="t('automation.grantDialog.title')"
    :ui="{ content: '[--dialog-width:32rem]' }"
    @update:open="
      (value: boolean) => {
        if (!value) emit('close')
      }
    "
  >
    <template #body>
      <div class="automation-grant">
        <UInput
          v-model="search"
          icon="i-lucide-search"
          size="sm"
          class="w-full"
          :aria-label="t('automation.grantDialog.search')"
          :placeholder="t('automation.grantDialog.search')"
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
      </div>
    </template>
    <template #footer>
      <SegmentedControl
        v-model="level"
        :items="levels"
        :label="t('automation.terminalAccess')"
        class="me-auto"
      />
      <UButton color="neutral" variant="outline" @click="emit('close')">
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

<style scoped>
.automation-grant {
  display: grid;
  gap: 10px;
  min-height: 0;
}
</style>
