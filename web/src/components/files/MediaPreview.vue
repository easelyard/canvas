<script setup lang="ts">
import { onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useDocumentVisibility } from '@vueuse/core'
import { usePreviewVisibility } from '../../composables/files/preview-visibility'
import { useI18n } from 'vue-i18n'
import { useCardWindow } from '../../composables/document-focus'
import PreviewStatus from './PreviewStatus.vue'

const { src } = defineProps<{
  src: string
  kind: 'audio' | 'video'
  title: string
  readOnly?: boolean
}>()
const emit = defineEmits<{ download: []; loaded: [width: number, height: number]; failed: [] }>()
const { t } = useI18n()
const root = useTemplateRef<HTMLElement>('root'),
  player = ref<HTMLMediaElement>()
const failed = ref(false)
const window = useCardWindow()
const visible = usePreviewVisibility(root)
const visibility = useDocumentVisibility({ document: window.document })
let position = 0,
  resume = false
watch([visible, visibility], ([onScreen, documentVisibility]) => {
  if (!onScreen || documentVisibility !== 'visible') {
    player.value?.pause()
    resume = false
  }
})
watch(
  () => src,
  (_, previous) => {
    position = previous ? player.value?.currentTime || 0 : 0
    resume = !!previous && !!player.value && !player.value.paused
    failed.value = false
  },
)
function loaded() {
  const media = player.value
  if (!media) return
  if (media instanceof HTMLVideoElement) {
    if (!media.videoWidth || !media.videoHeight) {
      loadFailed()
      return
    }
    emit('loaded', media.videoWidth, media.videoHeight)
  }
  if (position && Number.isFinite(media.duration))
    media.currentTime = Math.min(position, media.duration)
  if (resume && visible.value && visibility.value === 'visible') void media.play().catch(() => {})
  position = 0
  resume = false
}
function loadFailed() {
  if (failed.value) return
  failed.value = true
  emit('failed')
}
function keydown(event: KeyboardEvent) {
  if (
    event.key !== 'Escape' ||
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    window.document.fullscreenElement === player.value
  )
    event.stopPropagation()
}
onBeforeUnmount(() => {
  player.value?.pause()
  player.value?.removeAttribute('src')
  player.value?.load()
})
</script>

<template>
  <div ref="root" class="media-preview" :class="`media-preview-${kind}`" @keydown="keydown">
    <component
      :is="kind"
      v-if="!failed"
      ref="player"
      :src="src"
      :controls="!readOnly"
      preload="metadata"
      playsinline
      :aria-label="title"
      @loadedmetadata="loaded"
      @error="loadFailed"
    />
    <PreviewStatus
      v-else
      :message="t('panels.preview.mediaUnavailable')"
      :download="readOnly ? undefined : t('panels.file.downloadOriginal')"
      @download="emit('download')"
    />
  </div>
</template>

<style scoped>
.media-preview {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}
.media-preview video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: var(--ui-bg);
}
.media-preview audio {
  width: min(100%, 35rem);
  max-width: 100%;
}
</style>
