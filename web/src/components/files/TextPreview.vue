<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import type { FileMode, ReadingPosition } from '../../composables/files/file-view'
import { isHtmlFile } from '../../utils/files/markup'
import { isMarkdownFile } from '../../utils/notes/markdown-file'
import type { MarkdownResources } from '../../utils/notes/markdown'
import HtmlPreview from './HtmlPreview.vue'
import MarkdownPreview from './MarkdownPreview.vue'
import SourcePreview from './SourcePreview.vue'

// A text, as the document it is or as its source.
const { filename } = defineProps<{
  text: string
  filename: string
  resources?: MarkdownResources
  reading?: ReadingPosition
}>()
const view = defineModel<FileMode>('view', { required: true })
const emit = defineEmits<{ reading: [position: ReadingPosition] }>()
/** The kind of document it shows as, unless its source does. */
const document = computed(() => {
  if (view.value.mode === 'source') return undefined
  if (isHtmlFile(filename)) return 'html'
  return isMarkdownFile(filename) ? 'markdown' : undefined
})
const viewer = useTemplateRef<{ busy: boolean }>('viewer')
</script>

<template>
  <div
    class="text-preview"
    :aria-busy="viewer?.busy ?? false"
    :data-text-mode="document ? 'rendered' : 'source'"
  >
    <HtmlPreview v-if="document === 'html'" :text="text" :filename="filename" />
    <MarkdownPreview
      v-else-if="document === 'markdown'"
      ref="viewer"
      :text="text"
      :filename="filename"
      :resources="resources"
      :reading="reading"
      @reading="emit('reading', $event)"
    />
    <SourcePreview
      v-else
      ref="viewer"
      v-model:view="view"
      :text="text"
      :filename="filename"
      :reading="reading"
      @reading="emit('reading', $event)"
    />
  </div>
</template>

<style scoped>
.text-preview {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  width: auto;
  zoom: var(--content-zoom, 1);
  overflow: hidden;
  background: var(--ui-bg);
  color: var(--ui-text);
}
</style>
