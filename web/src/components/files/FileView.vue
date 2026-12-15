<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { useI18n } from 'vue-i18n'
import { computed, h, onBeforeUnmount, ref, watch } from 'vue'
import {
  BinaryFileError,
  TransportStreamError,
  readTextPreview,
} from '../../utils/files/text-preview'
import { filePreview, type FilePreview } from '../../utils/files/file-preview'
import type { ReadingPosition } from '../../composables/files/file-view'
import TextPreview from './TextPreview.vue'
import OfficePreview from './OfficePreview.vue'
import MediaPreview from './MediaPreview.vue'
import ImagePreview from './ImagePreview.vue'
import FileIcon from './FileIcon.vue'
import PreviewStatus from './PreviewStatus.vue'
import { downloadMedia, useMediaUrl } from '../../composables/files/media'
import { lazySurface } from '../../utils/lazy-surface'
import { reportDownloadError } from '../../composables/files/downloads'
import { apiFetch } from '../../api/api'
import CardContent from '../canvas/CardContent.vue'
import { useRetainedFrame } from '../../composables/files/retained-frame'
// The recording player loads with the first recording shown.
const CastPreview = lazySurface(
  () => import('./CastPreview.vue'),
  () => h(PreviewStatus, { loading: true }),
)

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
const emit = defineEmits<{
  reading: [value: ReadingPosition]
  kind: [kind: FilePreview]
  step: [offset: -1 | 1]
}>()
const { t } = useI18n()
const binary = ref<'file' | 'video'>()
const preview = computed<FilePreview>(
  () => binary.value ?? filePreview({ filename: props.filename }),
)
watch(preview, (kind) => emit('kind', kind), { immediate: true })
watch(
  () => props.path,
  () => {
    binary.value = undefined
    imageFailed.value = false
  },
)
const pdfPreview = navigator.pdfViewerEnabled
const {
  url,
  error: ticketError,
  retry: retryTicket,
  retryOnce: retryTicketOnce,
} = useMediaUrl(() =>
  ['image', 'audio', 'video', 'pdf'].includes(preview.value) ? props.path : undefined,
)
const imageFailed = ref(false)
function previewFailed() {
  if (!retryTicketOnce()) imageFailed.value = true
}
function download() {
  void downloadMedia(props.path, props.filename).catch(reportDownloadError)
}
defineExpose({ download, focus: () => content.value?.focus() })
// The body follows the one card content rule (CardContent); a frame takes its first click on a layer.
const content = ref<InstanceType<typeof CardContent>>()
const body = computed(() => content.value?.element)
// Whether the file holds focus; the card shows itself active while it does.
const active = defineModel<boolean>('active', { default: false })
const pdfHost = ref<HTMLElement>()
useRetainedFrame(pdfHost, () =>
  preview.value === 'pdf' && pdfPreview && url.value
    ? {
        key: `pdf:${props.frameKey}`,
        src: url.value,
        attributes: {
          class: 'file-preview',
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
    const result = await readTextPreview(
      props.path,
      props.size,
      current.signal,
      apiFetch,
      props.filename,
    )
    if (request !== current || current.signal.aborted) return
    text.value = result.text
    truncated.value = result.truncated
  } catch (reason) {
    if (request === current && !current.signal.aborted) {
      if (reason instanceof BinaryFileError)
        binary.value = reason instanceof TransportStreamError ? 'video' : 'file'
      else textError.value = reason instanceof Error ? reason : 'panels.file.unreadable'
    }
  } finally {
    if (request === current) textLoading.value = false
  }
}
watch(
  [body, () => props.path, preview],
  ([element, , kind]) => {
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
  <CardContent
    ref="content"
    v-model:active="active"
    class="file-body"
    :style="{ '--content-zoom': (zoom ?? 100) / 100 }"
    :data-preview-kind="preview"
    :label="filename"
    :read-only="readOnly"
    :layer="preview === 'office' || (preview === 'pdf' && pdfPreview && !!url)"
  >
    <PreviewStatus
      v-if="
        (['image', 'audio', 'video'].includes(preview) || (preview === 'pdf' && pdfPreview)) && !url
      "
      :retry="ticketError ? retryTicket : undefined"
      :loading="!ticketError"
    />
    <ImagePreview
      v-else-if="preview === 'image' && url && !imageFailed"
      :id="frameKey"
      :key="path"
      :src="url"
      :alt="filename"
      :read-only="readOnly"
      @failed="previewFailed"
    />
    <MediaPreview
      v-else-if="(preview === 'audio' || preview === 'video') && url"
      :key="path"
      :kind="preview"
      :src="url"
      :title="filename"
      :read-only="readOnly"
      @failed="previewFailed"
      @download="download"
    />
    <OfficePreview
      v-else-if="preview === 'office'"
      :key="path"
      :path="path"
      :filename="filename"
      :size="size"
      :read-only="readOnly"
      :tabindex="!mobile && !active ? -1 : 0"
      @step="emit('step', $event)"
      @escape="content?.focus()"
      @download="download"
    />
    <CastPreview
      v-else-if="preview === 'cast'"
      :path="path"
      :title="filename"
      :size="size"
      :read-only="readOnly"
      @download="download"
    />
    <div v-else-if="preview === 'text'" class="file-text-body">
      <PreviewStatus v-if="textLoading" loading />
      <PreviewStatus
        v-else-if="textError"
        :message="textError instanceof Error ? textError.message : t(textError)"
        :retry="loadText"
      />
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
        <span>{{ t('panels.preview.truncated') }}</span>
        <UButton variant="link" size="xs" class="shrink-0 p-0" @click="download">
          {{ t('panels.file.downloadOriginal') }}
        </UButton>
      </div>
    </div>
    <template v-else-if="preview === 'pdf' && pdfPreview && url">
      <div ref="pdfHost" class="file-preview-host" />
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
  </CardContent>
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
