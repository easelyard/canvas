<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { segment, write } from '../../api/api'
import type { NoteCanvasNode } from '../../api/types'
import { useAutomationEdit } from '../../composables/automation/automation'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { confirmAction } from '../../composables/dialogs'
import { useFeatureHeader } from '../../composables/feature/feature-header'
import { noteOwner } from '../../composables/notes/note-uploads'
import { notify } from '../../composables/notify'
import { chooseCanvases } from '../../composables/workspace/dialogs'
import AutomationBanner from '../automation/AutomationBanner.vue'
import SaveStatus from '../SaveStatus.vue'
import EditorActions from './EditorActions.vue'

// One note on the Notes page. It keeps its note while it is mounted: an editor that is left may
// still give its last word.
const props = defineProps<{ note: NoteCanvasNode }>()
const NoteEditor = defineAsyncComponent(() => import('./NoteEditor.vue'))
const { t } = useI18n()
const { edits, workspace, shell, route } = useCanvasScene()
const editor = ref<InstanceType<typeof NoteEditor>>()
const owner = noteOwner(props.note.id)
const agent = useAutomationEdit('note', () => props.note.id)
const held = computed(() => !!agent.value?.active)

function erase() {
  void confirmAction({
    title: t('panels.note.deleteTitle'),
    description: t('panels.note.deleteDetail'),
    button: t('common.delete'),
    danger: true,
    submit: async () => {
      await write('/api/notes/' + segment(props.note.id), 'DELETE')
      await workspace.sync().catch(notify.error)
    },
  })
}
function rename() {
  void confirmAction({
    title: t('panels.note.rename'),
    label: t('panels.note.title'),
    value: props.note.title,
    optional: true,
    maxlength: 200,
    button: t('common.save'),
    submit: async (title) => {
      if (held.value) return
      edits.editNote(props.note.id, { title })
      await edits.flushNotes()
    },
  })
}
useFeatureHeader(() => ({
  title: props.note.title || t('panels.note.name'),
  back: {
    label: t('panels.note.library'),
    onClick: () => route.parent(),
  },
  primary: {
    kind: 'button',
    label: t('app.canvases'),
    icon: 'i-lucide-layout-grid',
    onClick: () => void chooseCanvases({ kind: 'note', nodeId: props.note.id }),
  },
  more: [
    [
      ...(editor.value?.menu ?? []),
      {
        label: t('panels.note.rename'),
        icon: 'i-lucide-pencil',
        disabled: held.value,
        onSelect: rename,
      },
      {
        label: t('common.delete'),
        icon: 'i-lucide-trash-2',
        color: 'error',
        disabled: held.value,
        onSelect: erase,
      },
    ],
  ],
}))
</script>

<template>
  <section class="flex h-full flex-col gap-2 px-4">
    <div class="relative min-h-0 flex-1">
      <AutomationBanner v-if="agent" :edit="agent" />
      <NoteEditor
        ref="editor"
        :owner="owner"
        :scroll-key="'notes:' + note.id"
        :can-persist="() => false"
        :attachments="note.attachments ?? []"
        :content="note.content"
        :read-only="held"
        :insert-attachment="edits.noteAttachment(note.id)"
        @change="(content, base) => edits.editNoteText(note.id, content, base)"
        @flush="edits.flushNotes()"
      />
    </div>
    <EditorActions :read-only="held" :editor="editor" :mobile="shell.mobile">
      <SaveStatus :owner="owner.key" :size="shell.mobile ? 'lg' : 'sm'" />
    </EditorActions>
  </section>
</template>
