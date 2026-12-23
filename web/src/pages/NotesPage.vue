<script setup lang="ts">
import { computed, ref, defineAsyncComponent, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import UInput from '@nuxt/ui/components/Input.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UCheckbox from '@nuxt/ui/components/Checkbox.vue'
import { noteOwner } from '../composables/notes/note-uploads'
import { segment, write } from '../api/api'
import type { NoteCanvasNode } from '../api/types'
import { useCanvasScene } from '../composables/canvas/scene/scene'
import { useFeatureHeader } from '../composables/feature/feature-header'
import { useAutomationEdit } from '../composables/automation/automation'
import { confirmAction } from '../composables/dialogs'
import { chooseCanvases } from '../composables/workspace/dialogs'
import { notify } from '../composables/notify'
import { noteText } from '../utils/notes/note-document'
import { noteColor } from '../utils/status'
import FeaturePage from '../components/feature/FeaturePage.vue'
import FeatureEmpty from '../components/feature/FeatureEmpty.vue'
import SaveStatus from '../components/SaveStatus.vue'
import AutomationBanner from '../components/automation/AutomationBanner.vue'
import EditorActions from '../components/notes/EditorActions.vue'

const NoteEditor = defineAsyncComponent(() => import('../components/notes/NoteEditor.vue'))
const { t } = useI18n()
const { focus = '' } = defineProps<{ focus?: string }>()
const { edits, workspace, shell, route } = useCanvasScene()
const editor = ref<InstanceType<typeof NoteEditor>>()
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
const insertAttachment = computed(() => edits.noteAttachment(focus))
const agent = useAutomationEdit('note', () => focus)
async function create() {
  try {
    const created = await write<NoteCanvasNode>('/api/notes', 'POST', {})
    await workspace.sync()
    if (shell.featurePage === 'notes' && !focus) await route.feature('notes', created.id)
  } catch (reason) {
    notify.error(reason)
  }
}
function erase(note: NoteCanvasNode) {
  void confirmAction({
    title: t('panels.note.deleteTitle'),
    description: t('panels.note.deleteDetail'),
    button: t('common.delete'),
    danger: true,
    submit: async () => {
      await write('/api/notes/' + segment(note.id), 'DELETE')
      await workspace.sync().catch(notify.error)
    },
  })
}
function rename(note: NoteCanvasNode) {
  void confirmAction({
    title: t('panels.note.rename'),
    label: t('panels.note.title'),
    value: note.title,
    optional: true,
    maxlength: 200,
    button: t('common.save'),
    submit: async (title) => {
      if (agent.value?.active) return
      edits.editNote(note.id, { title })
      await edits.flushNotes()
    },
  })
}
useFeatureHeader(() => {
  const note = current.value
  if (!note)
    return {
      title: t('panels.note.library'),
      hideCounts: true,
      primary: { kind: 'button', label: t('app.addNote'), icon: 'i-lucide-plus', onClick: create },
    }
  return {
    title: note.title || t('panels.note.name'),
    hideCounts: true,
    back: {
      label: t('panels.note.library'),
      onClick: () => route.parent(),
    },
    primary: {
      kind: 'button',
      label: t('app.canvases'),
      icon: 'i-lucide-layout-grid',
      onClick: () => void chooseCanvases({ kind: 'note', nodeId: note.id }),
    },
    more: [
      [
        ...(editor.value?.menu ?? []),
        {
          label: t('panels.note.rename'),
          icon: 'i-lucide-pencil',
          disabled: agent.value?.active,
          onSelect: () => rename(note),
        },
        {
          label: t('common.delete'),
          icon: 'i-lucide-trash-2',
          color: 'error',
          disabled: agent.value?.active,
          onSelect: () => erase(note),
        },
      ],
    ],
  }
})
</script>

<template>
  <FeaturePage>
    <section v-if="current" :key="current.id" class="flex h-full flex-col gap-2 px-4">
      <div class="relative min-h-0 flex-1">
        <AutomationBanner v-if="agent" :edit="agent" />
        <NoteEditor
          ref="editor"
          :owner="noteOwner(current.id)"
          :scroll-key="'notes:' + current.id"
          :can-persist="() => false"
          :attachments="current.attachments ?? []"
          :content="current.content"
          :read-only="!!agent?.active"
          :insert-attachment="insertAttachment"
          @change="edits.editNote(current.id, { content: $event })"
          @flush="edits.flushNotes()"
        />
      </div>
      <EditorActions :read-only="!!agent?.active" :editor="editor" :mobile="shell.mobile">
        <SaveStatus :owner="current.id" :size="shell.mobile ? 'lg' : 'sm'" />
      </EditorActions>
    </section>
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
