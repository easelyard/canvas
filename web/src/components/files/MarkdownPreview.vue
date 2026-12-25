<script setup lang="ts">
import { computed, defineAsyncComponent, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { MarkdownDocument } from '@comark/vue'
import type { MarkdownDocument as MarkdownTree } from 'comark'
import UIcon from '@nuxt/ui/components/Icon.vue'
import {
  ProseA,
  ProseBlockquote,
  ProseCode,
  ProseEm,
  ProseH1,
  ProseH2,
  ProseH3,
  ProseH4,
  ProseHr,
  ProseImg,
  ProseLi,
  ProseOl,
  ProseP,
  ProsePre,
  ProseStrong,
  ProseTable,
  ProseTbody,
  ProseTd,
  ProseTh,
  ProseThead,
  ProseTr,
  ProseUl,
} from '@nuxt/ui/components/prose'
import type { ReadingPosition } from '../../composables/files/file-view'
import { useReadingPosition } from '../../composables/files/reading-position'
import { parseFileMarkdown, type MarkdownResources } from '../../utils/notes/markdown'
import DocumentLink from './DocumentLink.vue'

// A Markdown file as the document it describes.
const { reading, resources, text } = defineProps<{
  text: string
  filename: string
  /** Where the document's own links and images are read from. */
  resources?: MarkdownResources
  reading?: ReadingPosition
}>()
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
// KaTeX and its stylesheet load only when a document renders math.
const KatexMath = defineAsyncComponent(() =>
  Promise.all([
    import('../../composables/notes/katex-math'),
    import('katex/dist/katex.min.css'),
  ]).then(([math]) => math.KatexMath),
)
const prose = computed(() => ({
  Math: KatexMath,
  ProseA: resources ? DocumentLink : ProseA,
  ProseBlockquote,
  ProseCode,
  ProseEm,
  ProseH1,
  ProseH2,
  ProseH3,
  ProseH4,
  ProseHr,
  ProseImg,
  ProseLi,
  ProseOl,
  ProseP,
  ProsePre,
  ProseStrong,
  ProseTable,
  ProseTbody,
  ProseTd,
  ProseTh,
  ProseThead,
  ProseTr,
  ProseUl,
}))
const document = shallowRef<MarkdownTree>()
const failed = ref(false)
watch(
  [() => text, () => resources],
  async ([text, resources], _previous, onCleanup) => {
    let stale = false
    onCleanup(() => (stale = true))
    document.value = undefined
    failed.value = false
    try {
      const parsed = await parseFileMarkdown(text, resources)
      if (!stale) document.value = parsed
    } catch {
      if (!stale) failed.value = true
    }
  },
  { immediate: true },
)
defineExpose({ busy: computed(() => !document.value && !failed.value) })
</script>

<template>
  <div
    ref="element"
    class="text-preview-markdown outline-primary/25 -outline-offset-3 focus-visible:outline-3"
    :aria-label="filename"
    tabindex="0"
  >
    <div ref="content" class="text-preview-document">
      <div v-if="failed" class="text-preview-status" role="alert">
        {{ t('panels.preview.unavailable') }}
      </div>
      <Suspense v-else-if="document">
        <MarkdownDocument :value="document" :components="prose" />
        <template #fallback>
          <UIcon
            name="i-lucide-loader-circle"
            class="spinner size-3.5 shrink-0 motion-safe:animate-spin"
          />
        </template>
      </Suspense>
      <div v-else class="text-preview-status" role="status">
        <UIcon
          name="i-lucide-loader-circle"
          class="spinner size-3.5 shrink-0 motion-safe:animate-spin"
        />
        {{ t('common.loading') }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.text-preview-markdown {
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
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.text-preview-document :deep(> div > *:first-child) {
  margin-top: 0;
}
.text-preview-document :deep(> div > *:last-child) {
  margin-bottom: 0;
}
.text-preview-markdown :deep(p) {
  font-size: inherit;
  line-height: inherit;
  margin-block: 0.75rem;
}
.text-preview-markdown :deep(pre) {
  font-size: var(--text-sm);
  max-width: 100%;
  overflow: auto;
}
.text-preview-markdown :deep(img) {
  width: auto;
  max-width: 100%;
  height: auto;
}
.text-preview-markdown :deep(a) {
  overflow-wrap: anywhere;
}
.text-preview-markdown :deep(table) {
  font-size: var(--text-sm);
}
.text-preview-markdown :deep(.math.block) {
  overflow-x: auto;
  overflow-y: hidden;
}
.text-preview-status {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  min-height: 5rem;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
</style>
