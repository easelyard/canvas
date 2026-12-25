<script setup lang="ts">
import { computed } from 'vue'
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/vue-3'
import NoteFileChip from './NoteFileChip.vue'
import type { Attachment } from '../../api/types'

const { extension, node } = defineProps<NodeViewProps>()
const attachment = computed<Pick<Attachment, 'id' | 'filename'> | undefined>(() =>
  extension.options.attachments().find((item: Attachment) => item.id === node.attrs.id),
)
</script>

<template>
  <NodeViewWrapper
    as="span"
    class="note-attachment select-all"
    contenteditable="false"
    :data-note-attachment="node.attrs.id"
  >
    <NoteFileChip
      :name="attachment?.filename || '[file]'"
      :muted="!attachment"
      :title="attachment?.filename"
      :role="extension.options.preview ? undefined : 'button'"
      :aria-disabled="!attachment || undefined"
      class="note-attachment-button select-all"
      :class="{ 'pointer-events-none': extension.options.preview }"
    />
  </NodeViewWrapper>
</template>

<style scoped>
.note-attachment {
  display: inline-block;
  max-width: 100%;
  vertical-align: baseline;
  margin: 0 0.25rem;
}
</style>
