<script setup lang="ts">
import { computed, h, ref, shallowRef } from 'vue'
import type { FileMode, ReadingPosition } from '../../composables/files/file-view'
import { reportDownloadError } from '../../composables/files/downloads'
import { downloadMedia, useMediaUrl } from '../../composables/files/media'
import type { FilePreview } from '../../utils/files/file-preview'
import { lazySurface } from '../../utils/lazy-surface'
import ImagePreview from './ImagePreview.vue'
import MediaPreview from './MediaPreview.vue'
import OfficePreview from './OfficePreview.vue'
import PdfPreview from './PdfPreview.vue'
import PreviewStatus from './PreviewStatus.vue'
import TextFilePreview from './TextFilePreview.vue'
// The recording player loads with the first recording shown.
const CastPreview = lazySurface(
  () => import('./CastPreview.vue'),
  () => h(PreviewStatus, { loading: true }),
)

// A stored file in the viewer of its kind, for a card and the preview dialog alike. The default
// slot stands in for a file no viewer can show. A new path is a new instance: hosts key it.
const props = defineProps<{
  kind: FilePreview
  path: string
  filename: string
  size: number
  /** Keys a PDF's frame, so a remounted view keeps its page. */
  frameKey: string
  readOnly?: boolean
  /** The tab stop of a viewer that is a frame. */
  tabindex?: 0 | -1
  /** Where the reader left off in a text. */
  reading?: ReadingPosition
}>()
const view = defineModel<FileMode>('view', { required: true })
const emit = defineEmits<{
  /** The file named as text is not: another kind shows it. */
  binary: [kind: 'file' | 'video']
  reading: [value: ReadingPosition]
  step: [offset: -1 | 1]
  escape: []
}>()

const pdfViewer = navigator.pdfViewerEnabled
const needsTicket = computed(
  () => ['image', 'audio', 'video'].includes(props.kind) || (props.kind === 'pdf' && pdfViewer),
)
const {
  url,
  error: ticketError,
  retry,
  retryOnce,
} = useMediaUrl(() => (needsTicket.value ? props.path : undefined))
/** The size a picture, a video or a recording has of its own, once it is known. */
const natural = shallowRef<{ width: number; height: number }>()
const broken = ref(false)
const failed = computed(() => broken.value || (!!ticketError.value && !url.value))
const textReady = ref(false)
function loaded(width: number, height: number) {
  broken.value = false
  natural.value = { width, height }
}
function mediaFailed() {
  if (!retryOnce()) broken.value = true
}
function download() {
  void downloadMedia(props.path, props.filename).catch(reportDownloadError)
}
defineExpose({ natural, failed, textReady })
</script>

<template>
  <slot
    v-if="kind === 'file' || (kind === 'pdf' && !pdfViewer) || (kind === 'image' && broken)"
    :download="download"
  />
  <PreviewStatus
    v-else-if="needsTicket && !url"
    :loading="!ticketError"
    :retry="ticketError ? retry : undefined"
  />
  <ImagePreview
    v-else-if="kind === 'image'"
    :src="url"
    :alt="filename"
    :read-only="readOnly"
    @loaded="loaded"
    @failed="mediaFailed"
  />
  <MediaPreview
    v-else-if="kind === 'audio' || kind === 'video'"
    :kind="kind"
    :src="url"
    :title="filename"
    :read-only="readOnly"
    @loaded="loaded"
    @failed="mediaFailed"
    @download="download"
  />
  <PdfPreview
    v-else-if="kind === 'pdf'"
    :url="url"
    :title="filename"
    :frame-key="frameKey"
    :tabindex="tabindex"
  />
  <OfficePreview
    v-else-if="kind === 'office'"
    :path="path"
    :filename="filename"
    :size="size"
    :read-only="readOnly"
    :tabindex="tabindex"
    @step="emit('step', $event)"
    @escape="emit('escape')"
    @download="download"
  />
  <CastPreview
    v-else-if="kind === 'cast'"
    :path="path"
    :title="filename"
    :size="size"
    :read-only="readOnly"
    @loaded="loaded"
    @failed="broken = true"
    @download="download"
  />
  <TextFilePreview
    v-else
    v-model:view="view"
    :path="path"
    :filename="filename"
    :size="size"
    :reading="reading"
    :read-only="readOnly"
    @loaded="textReady = true"
    @binary="emit('binary', $event)"
    @reading="emit('reading', $event)"
  >
    <slot name="truncated" :download="download" />
  </TextFilePreview>
</template>
