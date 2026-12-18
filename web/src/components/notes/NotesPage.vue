<script setup lang="ts">
import { computed, ref, defineAsyncComponent } from 'vue'
import { useI18n } from 'vue-i18n'
import UInput from '@nuxt/ui/components/Input.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UCheckbox from '@nuxt/ui/components/Checkbox.vue'
import { noteOwner, type NoteInsertion } from '../../composables/notes/note-uploads'
import { segment, write } from '../../api/api'
import type { NoteCanvasNode } from '../../api/types'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { useFeatureHeader } from '../../composables/workspace/feature-header'
import { useAutomationEdit } from '../../composables/workspace/automation'
import { confirmAction } from '../../composables/workspace/dialogs'
import { notify } from '../../composables/notify'
import { insertNoteContent, noteText } from '../../utils/notes/note-document'
import { copyNote } from '../../composables/notes/copy-note'
import { noteColor } from '../../utils/status'
import FeaturePage from '../FeaturePage.vue'
import FeatureEmpty from '../FeatureEmpty.vue'
import SaveStatus from '../SaveStatus.vue'
import AutomationBanner from '../workspace/AutomationBanner.vue'
import EditorActions from './EditorActions.vue'

const NoteEditor = defineAsyncComponent(() => import('./NoteEditor.vue'))
const { t } = useI18n()
const { edits, workspace, shell } = useCanvasScene()
const editor = ref<InstanceType<typeof NoteEditor>>()
const query = ref('')
const unplaced = ref(false)
const selected = ref(shell.featurePage?.focus ?? '')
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
const current = computed(() => workspace.noteById(selected.value))
const insertAttachment = computed(() => {
  const id = selected.value
  return (value: NoteInsertion) => {
    const note = workspace.noteById(id)
    if (note) edits.editNote(id, { content: insertNoteContent(note.content, value) })
  }
})
const agent = useAutomationEdit('note', () => selected.value)
async function create() {
  try {
    const created = await write<NoteCanvasNode>('/api/notes', 'POST', {})
    await workspace.sync()
    selected.value = created.id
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
      await workspace.sync()
    },
  })
}
useFeatureHeader(() => ({
  title: t('panels.note.library'),
  hideCounts: true,
  ...(current.value
    ? {
        back: {
          label: t('common.back'),
          onClick: () => {
            selected.value = ''
          },
        },
      }
    : {
        primary: {
          kind: 'button' as const,
          label: t('app.addNote'),
          icon: 'i-lucide-plus',
          onClick: create,
        },
      }),
}))
</script>

<template>
  <FeaturePage>
    <section v-if="current" :key="current.id" class="flex h-full flex-col gap-2 px-4">
      <div class="flex items-center gap-1">
        <UInput
          :model-value="current.title"
          :placeholder="t('panels.note.title')"
          :aria-label="t('panels.note.title')"
          variant="none"
          class="min-w-0 flex-1"
          maxlength="200"
          :readonly="agent?.active"
          @update:model-value="edits.editNote(current.id, { title: $event })"
          @blur="edits.flushNotes()"
        />
        <SaveStatus :owner="current.id" />
        <UButton
          color="neutral"
          variant="ghost"
          icon="i-lucide-copy"
          :title="t('panels.note.copy')"
          :aria-label="t('panels.note.copy')"
          :disabled="!current.content || !editor"
          @click="copyNote(current.content, current.attachments)"
        />
        <UButton
          color="neutral"
          variant="ghost"
          icon="i-lucide-layout-grid"
          :title="t('app.canvases')"
          :aria-label="t('app.canvases')"
          @click="shell.membershipTarget = { kind: 'note', nodeId: current.id }"
        />
        <UButton
          color="neutral"
          variant="ghost"
          icon="i-lucide-trash-2"
          :title="t('common.delete')"
          :aria-label="t('common.delete')"
          :disabled="agent?.active"
          @click="erase(current)"
        />
      </div>
      <div class="relative min-h-0 flex-1 border-y border-default">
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
      <EditorActions v-if="!agent?.active" :editor="editor" :mobile="shell.mobile" />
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
            @click="selected = note.id"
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
            @click="shell.membershipTarget = { kind: 'note', nodeId: note.id }"
          />
        </li>
      </ul>
    </div>
  </FeaturePage>
</template>
