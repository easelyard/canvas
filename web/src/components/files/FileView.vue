<script setup lang="ts">
import UIcon from '@nuxt/ui/components/Icon.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import { useI18n } from 'vue-i18n'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { BinaryFileError, readTextPreview } from '../../utils/files/text-preview'
import { filePreview, type FilePreview } from '../../utils/files/file-preview'
import type { ReadingPosition } from '../../composables/files/file-view'
import TextPreview from './TextPreview.vue'
import MediaPreview from './MediaPreview.vue'
import ImagePreview from './ImagePreview.vue'
import FileIcon from './FileIcon.vue'
import { downloadMedia, useMediaUrl } from '../../composables/files/media'
import { reportDownloadError } from '../../composables/files/downloads'
import { apiFetch } from '../../api/api'
import { useCardContentFocus } from '../../composables/canvas/card-content-focus'
import { useRetainedFrame } from '../../composables/files/retained-frame'

// One stored file shown in place: media, PDF, text or a download button.
const props = defineProps<{
  /** The content's URL; it changes whenever the content does. */
  path: string
  filename: string
  size: number
  /** Keys the retained PDF frame, so a remounted view keeps its page. */
  frameKey: string
  readOnly?: boolean
  mobile?: boolean
  zoom?: number
  rendered: boolean
  wrap: boolean
  /** Where the reader left off in this text, as `useFileView` keeps it. */
  reading?: ReadingPosition
}>()
const formatted = defineModel<boolean>('formatted', { required: true })
const highlighted = defineModel<boolean>('highlighted', { required: true })
const emit = defineEmits<{ reading: [value: ReadingPosition]; kind: [kind: FilePreview] }>()
const { t } = useI18n()
const binary = ref(false)
const preview = computed<FilePreview>(() =>
  binary.value ? 'file' : filePreview({ filename: props.filename }),
)
watch(preview, (kind) => emit('kind', kind), { immediate: true })
watch(
  () => props.path,
  () => {
    binary.value = false
    imageFailed.value = false
  },
)
const pdfPreview = navigator.pdfViewerEnabled
const {
  url,
  error: ticketError,
  retry: retryTicket,
} = useMediaUrl(() =>
  ['image', 'audio', 'video', 'pdf'].includes(preview.value) ? props.path : undefined,
)
const imageFailed = ref(false)
function download() {
  void downloadMedia(props.path, props.filename).catch(reportDownloadError)
}
defineExpose({ download })
const body = ref<HTMLElement>()
const {
  active,
  focus: focusContent,
  pointerDown,
} = useCardContentFocus(body, () => !!props.readOnly)
const pdfHost = ref<HTMLElement>()
useRetainedFrame(pdfHost, () =>
  preview.value === 'pdf' && pdfPreview && url.value
    ? {
        key: `pdf:${props.frameKey}`,
        src: url.value,
        attributes: {
          class: 'file-preview nowheel',
          title: props.filename,
          referrerpolicy: 'no-referrer',
          tabindex: !props.mobile && !active.value ? '-1' : '0',
        },
      }
    : undefined,
)
const text = ref('')
const textLoading = ref(false)
const textError = ref<string | Error>('')
const truncated = ref(false)
let visibility: IntersectionObserver | undefined
let request: AbortController | undefined
async function loadText() {
  if (preview.value !== 'text') return
  request?.abort()
  const current = (request = new AbortController())
  textLoading.value = true
  textError.value = ''
  truncated.value = false
  try {
    const result = await readTextPreview(props.path, props.size, current.signal, apiFetch)
    if (request !== current || current.signal.aborted) return
    text.value = result.text
    truncated.value = result.truncated
  } catch (reason) {
    if (request === current && !current.signal.aborted) {
      if (reason instanceof BinaryFileError) binary.value = true
      else textError.value = reason instanceof Error ? reason : 'panels.file.unreadable'
    }
  } finally {
    if (request === current) textLoading.value = false
  }
}
watch(
  [body, () => props.path, preview],
  ([element, _path, kind]) => {
    request?.abort()
    request = undefined
    visibility?.disconnect()
    text.value = ''
    textError.value = ''
    truncated.value = false
    textLoading.value = kind === 'text'
    if (!element || kind !== 'text') return
    visibility = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        visibility?.disconnect()
        void loadText()
      },
      { rootMargin: '200px' },
    )
    visibility.observe(element)
  },
  { immediate: true, flush: 'post' },
)
onBeforeUnmount(() => {
  request?.abort()
  visibility?.disconnect()
})
</script>

<template>
  <div
    ref="body"
    class="file-body card-content nodrag nopan outline-primary/25 -outline-offset-3 focus-visible:outline-3"
    :style="{ '--content-zoom': (zoom ?? 100) / 100 }"
    :data-content-active="active"
    :data-preview-kind="preview"
    :tabindex="readOnly ? -1 : 0"
    :aria-label="filename"
    :inert="readOnly || undefined"
    :aria-hidden="readOnly || undefined"
    @pointerdown.capture="pointerDown"
    @pointerdown.stop
    @dblclick.stop
  >
    <div
      v-if="
        (['image', 'audio', 'video'].includes(preview) || (preview === 'pdf' && pdfPreview)) && !url
      "
      class="file-text-status"
      :role="ticketError ? 'alert' : 'status'"
    >
      <template v-if="ticketError"
        ><span>{{ t('panels.preview.unavailable') }}</span
        ><UButton variant="link" size="xs" @click="retryTicket">{{
          t('common.retry')
        }}</UButton></template
      >
      <template v-else
        ><UIcon
          name="i-lucide-loader-circle"
          class="spinner size-3.5 shrink-0 motion-safe:animate-spin"
        />{{ t('common.loading') }}</template
      >
    </div>
    <ImagePreview
      v-else-if="preview === 'image' && url && !imageFailed"
      :id="frameKey"
      :key="path"
      :src="url"
      :alt="filename"
      :read-only="readOnly"
      @failed="imageFailed = true"
    />
    <MediaPreview
      v-else-if="(preview === 'audio' || preview === 'video') && url"
      :key="path"
      :kind="preview"
      :src="url"
      :title="filename"
      :read-only="readOnly"
      @download="download"
    />
    <div v-else-if="preview === 'text'" class="file-text-body nowheel" @wheel.stop>
      <div v-if="textLoading" class="file-text-status" role="status">
        <UIcon
          name="i-lucide-loader-circle"
          class="spinner size-3.5 shrink-0 motion-safe:animate-spin"
        />
        {{ t('common.loading') }}
      </div>
      <div v-else-if="textError" class="file-text-status" role="alert">
        <span>{{ textError instanceof Error ? textError.message : t(textError) }}</span
        ><UButton variant="link" size="xs" @click="loadText">{{ t('common.retry') }}</UButton>
      </div>
      <TextPreview
        v-else
        v-model:formatted="formatted"
        v-model:highlighted="highlighted"
        :text="text"
        :filename="filename"
        :rendered="rendered"
        :wrap="wrap"
        :reading="reading"
        :read-only="readOnly"
        @reading="(value) => emit('reading', value)"
      />
      <div v-if="truncated" class="file-text-truncated">
        <span>{{ t('panels.preview.truncated') }}</span
        ><UButton variant="link" size="xs" class="shrink-0 p-0" @click="download">{{
          t('panels.file.downloadOriginal')
        }}</UButton>
      </div>
    </div>
    <template v-else-if="preview === 'pdf' && pdfPreview && url">
      <div ref="pdfHost" class="file-preview-host" />
      <div
        v-if="!mobile && !active"
        class="file-preview-activate card-content-activate outline-primary/25 -outline-offset-3 focus-visible:outline-3"
        role="button"
        tabindex="0"
        :aria-label="t('common.openCard', { name: filename })"
        @click.stop="focusContent"
        @keydown.enter.stop.prevent="focusContent"
        @keydown.space.stop.prevent="focusContent"
      />
    </template>
    <UButton
      v-else
      color="neutral"
      variant="ghost"
      :label="filename"
      class="file-download min-w-0 flex-1 flex-col justify-center gap-3.5 rounded-none p-6"
      :ui="{ label: 'max-w-full' }"
      :aria-label="t('panels.file.downloadNamed', { name: filename })"
      @click="download"
    >
      <template #leading><FileIcon :name="filename" size="2.5rem" /></template>
    </UButton>
  </div>
</template>

<style scoped>
.file-body {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}
.file-preview-host {
  width: 100%;
  height: 100%;
}
.file-preview-host :deep(.file-preview) {
  display: block;
  border: 0;
  width: 100%;
  height: 100%;
  background: var(--paper);
  color-scheme: light;
}
.file-text-body {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--ui-bg);
}
.file-text-status {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 12px;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.file-text-truncated {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  flex: 0 0 auto;
  padding: 7px 10px;
  border-top: 1px solid var(--ui-border);
  font-size: var(--text-xs);
  color: var(--ui-text-muted);
}
</style>
