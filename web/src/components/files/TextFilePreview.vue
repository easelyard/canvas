<script setup lang="ts">
import { ref } from 'vue'
import { useIntersectionObserver } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { apiFetch } from '../../api/api'
import { useApiResource } from '../../composables/api-resource'
import type { FileMode, ReadingPosition } from '../../composables/files/file-view'
import { errorMessage } from '../../composables/notify'
import {
  BinaryFileError,
  TransportStreamError,
  readTextPreview,
} from '../../utils/files/text-preview'
import PreviewStatus from './PreviewStatus.vue'
import TextPreview from './TextPreview.vue'

// A stored text file, read once it comes near the screen. Bytes that turn out not to be text are
// for another viewer (`binary`). The slot follows the notice that only the file's start shows.
const props = defineProps<{
  path: string
  filename: string
  size: number
  readOnly?: boolean
  reading?: ReadingPosition
}>()
const view = defineModel<FileMode>('view', { required: true })
const emit = defineEmits<{
  loaded: []
  binary: [kind: 'file' | 'video']
  reading: [value: ReadingPosition]
}>()
const { t } = useI18n()
const root = ref<HTMLElement>()
const near = ref(false)
const { stop } = useIntersectionObserver(
  root,
  (entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return
    near.value = true
    stop()
  },
  { rootMargin: '200px' },
)
const { result, failure, refresh } = useApiResource(
  () => (near.value ? props.path : undefined),
  async (signal) => {
    try {
      const file = await readTextPreview(props.path, props.size, signal, apiFetch, props.filename)
      emit('loaded')
      return file
    } catch (reason) {
      if (reason instanceof BinaryFileError)
        emit('binary', reason instanceof TransportStreamError ? 'video' : 'file')
      throw reason
    }
  },
)
</script>

<template>
  <div ref="root" class="text-file">
    <TextPreview
      v-if="result"
      v-model:view="view"
      :text="result.text"
      :filename="filename"
      :reading="reading"
      :read-only="readOnly"
      @reading="emit('reading', $event)"
    />
    <PreviewStatus v-else-if="failure" :message="errorMessage(failure)" :retry="refresh" />
    <PreviewStatus v-else loading />
    <div v-if="result?.truncated" class="text-file-truncated">
      <span>{{ t('panels.preview.truncated') }}</span>
      <slot />
    </div>
  </div>
</template>

<style scoped>
.text-file {
  display: flex;
  flex: 1;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--ui-bg);
}
.text-file-truncated {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.5rem;
  flex: 0 0 auto;
  padding: 0.5rem 0.75rem;
  border-top: 1px solid var(--ui-border);
  font-size: var(--text-xs);
  color: var(--ui-text-muted);
}
</style>
