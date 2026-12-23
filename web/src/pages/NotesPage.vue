<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import UInput from '@nuxt/ui/components/Input.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UCheckbox from '@nuxt/ui/components/Checkbox.vue'
import { write } from '../api/api'
import type { NoteCanvasNode } from '../api/types'
import { useCanvasScene } from '../composables/canvas/scene/scene'
import { useFeatureHeader } from '../composables/feature/feature-header'
import { chooseCanvases } from '../composables/workspace/dialogs'
import { notify } from '../composables/notify'
import { noteText } from '../utils/notes/note-document'
import { noteColor } from '../utils/status'
import FeaturePage from '../components/feature/FeaturePage.vue'
import FeatureEmpty from '../components/feature/FeatureEmpty.vue'
import NoteDetail from '../components/notes/NoteDetail.vue'

const { t } = useI18n()
const { focus = '' } = defineProps<{ focus?: string }>()
const { workspace, shell, route } = useCanvasScene()
const query = ref('')
const unplaced = ref(false)
const filtered = computed(() => {
  const term = query.value.trim().toLowerCase()
  return [...workspace.notes.values()].filter(
    ({ note, names }) =>
      (!unplaced.value || !names.length) &&
      (!term ||
        [note.title, noteText(note.content, note.attachments), ...names].some((text) =>
          text.toLowerCase().includes(term),
        )),
  )
})
const current = computed(() => workspace.noteById(focus))
watchEffect(() => {
  if (focus && workspace.state && !current.value) route.parent(undefined, true)
})
async function create() {
  try {
    const created = await write<NoteCanvasNode>('/api/notes', 'POST', {})
    await workspace.sync()
    if (shell.featurePage === 'notes' && !focus) await route.feature('notes', created.id)
  } catch (reason) {
    notify.error(reason)
  }
}
useFeatureHeader(() =>
  current.value
    ? undefined
    : {
        title: t('panels.note.library'),
        primary: {
          kind: 'button',
          label: t('app.addNote'),
          icon: 'i-lucide-plus',
          onClick: create,
        },
      },
)
</script>

<template>
  <FeaturePage>
    <NoteDetail v-if="current" :key="current.id" :note="current" />
    <div v-else class="px-4">
      <div class="mb-3 flex items-center gap-4">
        <UInput
          v-model="query"
          icon="i-lucide-search"
          :placeholder="t('panels.note.search')"
          :aria-label="t('panels.note.search')"
          class="min-w-0 flex-1"
        />
        <UCheckbox v-model="unplaced" :label="t('app.unplacedOnly')" />
      </div>
      <FeatureEmpty
        v-if="!filtered.length"
        icon="i-lucide-sticky-note"
        :title="t('panels.note.empty')"
      />
      <ul v-else class="divide-y divide-default">
        <li v-for="{ note, names } in filtered" :key="note.id" class="flex items-center gap-1 py-1">
          <UButton
            color="neutral"
            variant="ghost"
            class="min-w-0 flex-1 justify-start text-start"
            @click="route.feature('notes', note.id)"
          >
            <span
              class="size-2 shrink-0 rounded-full"
              :style="{ background: noteColor(note.color) }"
            />
            <span class="grid min-w-0 gap-0.5">
              <span class="truncate">{{ note.title || t('app.note') }}</span>
              <span class="truncate text-xs font-normal text-muted">
                {{ noteText(note.content, note.attachments) }}
              </span>
              <span class="truncate text-xs font-normal text-dimmed">
                {{ names.join(' · ') || t('app.unplacedOnly') }}
              </span>
            </span>
          </UButton>
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-layout-grid"
            :title="t('app.canvases')"
            :aria-label="t('app.canvases')"
            @click="chooseCanvases({ kind: 'note', nodeId: note.id })"
          />
        </li>
      </ul>
    </div>
  </FeaturePage>
</template>
