<script setup lang="ts">
import { ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FileMode, ReadingPosition } from '../../composables/files/file-view'
import { useReadingPosition } from '../../composables/files/reading-position'
import { notify } from '../../composables/notify'
import { processCodePreview } from '../../utils/files/code-preview'
import type { CodePreviewResult } from '../../utils/files/code-preview-language'

// A text file as it is written, formatted and highlighted in a worker when the view asks for it.
const { reading, text, filename } = defineProps<{
  text: string
  filename: string
  reading?: ReadingPosition
}>()
const view = defineModel<FileMode>('view', { required: true })
const emit = defineEmits<{ reading: [position: ReadingPosition] }>()
const { t } = useI18n()
const element = useTemplateRef<HTMLElement>('element')
const content = useTemplateRef<HTMLElement>('content')
useReadingPosition(
  element,
  content,
  () => reading,
  (position) => emit('reading', position),
)
const code = shallowRef<CodePreviewResult>()
const processing = ref(false)
const warn = (format: boolean) =>
  notify.warning(t(format ? 'panels.preview.formatFailed' : 'panels.preview.highlightFailed'))
watch(
  [() => text, () => filename, () => view.value.formatted, () => view.value.highlighted],
  async ([text, filename, format, highlight], [previousText], onCleanup) => {
    const controller = new AbortController()
    const { signal } = controller
    onCleanup(() => controller.abort())
    processing.value = format || highlight
    if (!processing.value || text !== previousText) code.value = undefined
    if (!processing.value) return
    try {
      const result = await processCodePreview({ text, filename, format, highlight }, signal)
      if (signal.aborted) return
      code.value = result
      if (!result.formatError && !result.highlightError) return
      view.value = {
        ...view.value,
        formatted: format && !result.formatError,
        highlighted: highlight && !result.highlightError,
      }
      warn(!!result.formatError)
    } catch {
      // A transient worker or chunk failure shows plain text without changing preferences.
      if (signal.aborted) return
      code.value = undefined
      warn(format)
    } finally {
      if (!signal.aborted) processing.value = false
    }
  },
  { immediate: true },
)
defineExpose({ busy: processing })
</script>

<template>
  <pre
    ref="element"
    class="text-preview-source outline-primary/25 -outline-offset-3 focus-visible:outline-3"
    :class="{ 'text-preview-wrap': view.wrap, shiki: !!code?.tokens }"
    :aria-label="filename"
    tabindex="0"
  ><span ref="content" class="text-preview-lines"><template v-if="code?.tokens"><span v-for="(token, index) in code.tokens" :key="index" :style="token.style">{{ token.text }}</span></template><template v-else>{{ code?.text ?? text }}</template></span></pre>
</template>

<style scoped>
.text-preview-source {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  margin: 0;
  padding: 0.75rem;
  user-select: text;
  -webkit-user-select: text;
  touch-action: pan-x pan-y;
  scrollbar-width: thin;
  font-family: var(--content-font-family, monospace);
  font-feature-settings: var(--content-font-features);
  font-size: var(--text-base);
  line-height: 1.5;
  white-space: pre;
  tab-size: 4;
}
.text-preview-wrap {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.text-preview-lines {
  display: block;
  min-width: 100%;
  width: max-content;
}
.text-preview-wrap .text-preview-lines {
  width: 100%;
}
</style>
