<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import UEditor from '@nuxt/ui/components/Editor.vue'
import { Node, type Editor, type EditorOptions, type Extensions } from '@tiptap/core'
import { VueNodeViewRenderer } from '@tiptap/vue-3'
import { noteDocument } from '../../utils/notes/note-document'
import { NoteDivider, type LineOptions } from '../../utils/notes/note-lines'
import type { Attachment } from '../../api/types'
import NoteAttachment from './NoteAttachment.vue'

const { content, section, attachments } = defineProps<{
  content: string
  attachments?: Pick<Attachment, 'id' | 'filename'>[]
  editable?: boolean
  section?: LineOptions['section']
  extensions?: Extensions
  editorProps?: EditorOptions['editorProps']
}>()
const { t } = useI18n()
const input = useTemplateRef<{ editor?: Editor }>('input')
const value = computed(() => noteDocument(content))
const lines = NoteDivider.configure({ label: t('panels.note.task'), section: section })
// Not selectable: arrow keys step over a capsule and typing never replaces it.
// ProseMirror handles its events like any leaf; the editor opens previews.
const extension = Node.create({
  name: 'noteAttachment',
  inline: true,
  group: 'inline',
  atom: true,
  selectable: false,
  addOptions: () => ({ attachments: () => attachments ?? [], preview: !section }),
  addAttributes: () => ({ id: { default: null } }),
  parseHTML: () => [],
  renderText: ({ node }) =>
    attachments?.find((attachment) => attachment.id === node.attrs.id)?.filename ?? '[file]',
  renderHTML: ({ node }) => ['span', { 'data-note-attachment': node.attrs.id }, '[file]'],
  addNodeView: () => VueNodeViewRenderer(NoteAttachment, { stopEvent: () => false }),
})
defineExpose({ editor: computed(() => input.value?.editor) })
</script>

<template>
  <UEditor
    ref="input"
    :model-value="value"
    content-type="json"
    :starter-kit="false"
    :image="false"
    :mention="false"
    :extensions="[extension, lines, ...(extensions ?? [])]"
    :editable="editable"
    :enable-input-rules="false"
    :enable-paste-rules="false"
    :editor-props="editorProps ?? { attributes: { role: 'document' } }"
    class="note-editor"
  />
</template>

<style scoped>
.note-editor :deep(hr) {
  margin-block: 0.5lh;
  border-color: var(--ui-border-accented);
}
/* The editor's theme sets a line height in rem, which a zoomed note's text would outgrow. */
.note-editor :deep(p) {
  margin: 0;
  min-height: 1lh;
  line-height: 1.75;
}
.note-editor :deep(.note-section) {
  margin-top: 0;
  padding-top: 0.2lh;
}
.note-editor :deep(.note-current-section),
.note-editor :deep(.note-current-section + .note-section) {
  margin-inline-start: -0.625rem;
  padding-inline-start: 0.5rem;
  border-inline-start: 2px solid var(--ui-primary);
}
.note-editor :deep(.note-task-marker) {
  display: none;
}
.note-editor :deep(.note-task) {
  width: 1em;
  height: 1em;
  margin: 0;
  vertical-align: -0.12em;
  accent-color: var(--ui-primary);
}
.note-editor :deep(.note-task:enabled) {
  cursor: pointer;
}
.note-editor :deep(.note-done) {
  text-decoration: line-through;
  color: var(--ui-text-muted);
}
</style>
