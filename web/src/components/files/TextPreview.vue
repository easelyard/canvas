<script setup lang="ts">
import UIcon from '@nuxt/ui/components/Icon.vue'
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { MarkdownDocument } from '@comark/vue'
import type { MarkdownDocument as MarkdownTree } from 'comark'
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
import { notify } from '../../composables/notify'
import { processCodePreview } from '../../utils/files/code-preview'
import type { CodePreviewResult } from '../../utils/files/code-preview-language'
import {
  isMarkdownFile,
  parseFileMarkdown,
  type MarkdownResources,
} from '../../utils/notes/markdown'
import { isHtmlFile } from '../../utils/files/markup'
import HtmlPreview from './HtmlPreview.vue'
import DocumentLink from './DocumentLink.vue'
import type { FileMode, ReadingPosition } from '../../composables/files/file-view'

const props = withDefaults(
  defineProps<{
    text: string
    filename: string
    resources?: MarkdownResources
    reading?: ReadingPosition
    readOnly?: boolean
  }>(),
  { readOnly: false },
)
const view = defineModel<FileMode>('view', { required: true })
const emit = defineEmits<{ reading: [position: ReadingPosition] }>()
const { t } = useI18n()
const rendered = computed(() => view.value.mode === 'rendered')
const renderHtml = computed(() => rendered.value && isHtmlFile(props.filename))
const renderMarkdown = computed(() => rendered.value && isMarkdownFile(props.filename))
const formatted = computed(() => view.value.formatted)
const highlighted = computed(() => view.value.highlighted)
const code = shallowRef<CodePreviewResult>()
const processing = ref(false)
watch(
  [() => props.text, () => props.filename, formatted, highlighted, renderMarkdown, renderHtml],
  async (value, previous, onCleanup) => {
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    processing.value = false
    if (value[0] !== previous?.[0] || value[1] !== previous?.[1]) code.value = undefined
    if (renderMarkdown.value || renderHtml.value || (!formatted.value && !highlighted.value)) {
      code.value = undefined
      return
    }
    processing.value = true
    try {
      const result = await processCodePreview(
        {
          text: props.text,
          filename: props.filename,
          format: formatted.value,
          highlight: highlighted.value,
        },
        controller.signal,
      )
      if (controller.signal.aborted) return
      code.value = result
      if (result.formatError || result.highlightError) {
        view.value = {
          ...view.value,
          formatted: formatted.value && !result.formatError,
          highlighted: highlighted.value && !result.highlightError,
        }
        notify.warning(
          t(result.formatError ? 'panels.preview.formatFailed' : 'panels.preview.highlightFailed'),
        )
      }
    } catch {
      // A transient worker or chunk failure shows plain text without changing preferences.
      if (controller.signal.aborted) return
      code.value = undefined
      notify.warning(
        t(formatted.value ? 'panels.preview.formatFailed' : 'panels.preview.highlightFailed'),
      )
    } finally {
      if (!controller.signal.aborted) processing.value = false
    }
  },
  { immediate: true },
)
const document = shallowRef<MarkdownTree>()
const failed = ref(false),
  loading = ref(false)
const readingElement = ref<HTMLElement>(),
  readingContent = ref<HTMLElement>()
let restoreFrame = 0,
  intentUntil = 0,
  pointerDown = false,
  layout = ''
const geometry = (element: HTMLElement) =>
  [element.clientWidth, element.clientHeight, element.scrollWidth, element.scrollHeight].join(':')
function restoreReading() {
  intentUntil = 0
  pointerDown = false
  cancelAnimationFrame(restoreFrame)
  restoreFrame = requestAnimationFrame(() => {
    restoreFrame = 0
    const element = readingElement.value
    if (
      !props.reading ||
      !element?.clientWidth ||
      !element.clientHeight ||
      loading.value ||
      failed.value
    )
      return
    // Browser clamping is only a presentation adjustment, never a saved user edit.
    element.scrollLeft = props.reading.x
    element.scrollTop = props.reading.y
    layout = geometry(element)
  })
}
function readingIntent(event: Event) {
  if (props.readOnly || !props.reading || !readingElement.value || loading.value || failed.value)
    return
  if (
    event instanceof KeyboardEvent &&
    ![
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'PageUp',
      'PageDown',
      'Home',
      'End',
      ' ',
    ].includes(event.key)
  )
    return
  intentUntil = performance.now() + 1200
  if (event.type === 'pointerdown') pointerDown = true
}
function rememberReading() {
  const element = readingElement.value
  if (!element || !props.reading || props.readOnly || loading.value || failed.value || restoreFrame)
    return
  if (geometry(element) !== layout) {
    restoreReading()
    return
  }
  if (!pointerDown && performance.now() > intentUntil) return
  intentUntil = performance.now() + 1200
  emit('reading', { x: element.scrollLeft, y: element.scrollTop })
}
useResizeObserver([readingElement, readingContent], restoreReading)
useEventListener(readingElement, 'wheel', readingIntent, { passive: true })
useEventListener(readingElement, 'pointerdown', readingIntent, { passive: true })
useEventListener(readingElement, 'keydown', readingIntent)
useEventListener(readingElement, 'scroll', rememberReading, { passive: true })
useEventListener(readingElement, 'scrollend', () => {
  intentUntil = 0
})
useEventListener(window, ['pointerup', 'pointercancel', 'blur'], () => {
  pointerDown = false
})
watch(
  [
    readingElement,
    readingContent,
    renderMarkdown,
    () => view.value.wrap,
    () => props.text,
    loading,
    code,
  ],
  restoreReading,
  { flush: 'post' },
)
onBeforeUnmount(() => {
  cancelAnimationFrame(restoreFrame)
  pointerDown = false
  intentUntil = 0
})
// KaTeX and its stylesheet load only when a document renders math.
const KatexMath = defineAsyncComponent(() =>
  Promise.all([
    import('../../composables/notes/katex-math'),
    import('katex/dist/katex.min.css'),
  ]).then(([math]) => math.KatexMath),
)
const prose = computed(() => ({
  Math: KatexMath,
  ProseA: props.resources ? DocumentLink : ProseA,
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
let revision = 0
watch(
  [() => props.text, renderMarkdown, () => props.resources],
  async () => {
    const current = ++revision
    document.value = undefined
    failed.value = false
    loading.value = false
    if (!renderMarkdown.value) return
    loading.value = true
    try {
      const value = await parseFileMarkdown(props.text, props.resources)
      if (current === revision) document.value = value
    } catch {
      if (current === revision) failed.value = true
    } finally {
      if (current === revision) loading.value = false
    }
  },
  { immediate: true },
)
</script>

<template>
  <div
    class="text-preview"
    :aria-busy="processing || loading"
    :data-text-mode="renderMarkdown || renderHtml ? 'rendered' : 'source'"
  >
    <HtmlPreview v-if="renderHtml" :text="text" :filename="filename" />
    <pre
      v-else-if="!renderMarkdown"
      ref="readingElement"
      class="text-preview-source outline-primary/25 -outline-offset-3 focus-visible:outline-3"
      :class="{ 'text-preview-wrap': view.wrap, shiki: !!code?.tokens }"
      :aria-label="filename"
      tabindex="0"
    ><span ref="readingContent" class="text-preview-lines"><template v-if="code?.tokens"><span v-for="(token, index) in code.tokens" :key="index" :style="token.style">{{ token.text }}</span></template><template v-else>{{ code?.text ?? text }}</template></span></pre>
    <div
      v-else
      ref="readingElement"
      class="text-preview-markdown outline-primary/25 -outline-offset-3 focus-visible:outline-3"
      :aria-label="filename"
      tabindex="0"
    >
      <div ref="readingContent" class="text-preview-document">
        <div v-if="loading" class="text-preview-status" role="status">
          <UIcon
            name="i-lucide-loader-circle"
            class="spinner size-3.5 shrink-0 motion-safe:animate-spin"
          />
          {{ t('common.loading') }}
        </div>
        <div v-else-if="failed" class="text-preview-status" role="alert">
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
      </div>
    </div>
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
.text-preview-source,
.text-preview-markdown {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  margin: 0;
  padding: 0.75rem;
  user-select: text;
  -webkit-user-select: text;
  touch-action: pan-x pan-y;
  scrollbar-width: thin;
}
.text-preview-source {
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
.text-preview-markdown {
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
