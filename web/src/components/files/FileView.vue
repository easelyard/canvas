<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import type { FileMode, ReadingPosition } from '../../composables/files/file-view'
import { filePreview } from '../../utils/files/file-preview'
import CardContent from '../canvas/CardContent.vue'
import FileContent from './FileContent.vue'
import FileIcon from './FileIcon.vue'

// One stored file as a card's body: its viewer, or a download button for a file without one.
const { filename } = defineProps<{
  /** The content's URL; it changes whenever the content does. */
  path: string
  filename: string
  size: number
  /** Keys the retained PDF frame, so a remounted view keeps its page. */
  frameKey: string
  readOnly?: boolean
  mobile?: boolean
  zoom?: number
  /** Where the reader left off in this text, as `useFileView` keeps it. */
  reading?: ReadingPosition
}>()
const view = defineModel<FileMode>('view', { required: true })
const emit = defineEmits<{
  reading: [value: ReadingPosition]
  step: [offset: -1 | 1]
}>()
const { t } = useI18n()
const binary = ref<'file' | 'video'>()
const kind = computed(() => binary.value ?? filePreview({ filename: filename }))
const body = useTemplateRef<InstanceType<typeof CardContent>>('body')
const file = useTemplateRef<InstanceType<typeof FileContent>>('file')
/** A viewer in a frame takes its first click on a layer. */
const framed = computed(
  () =>
    kind.value === 'office' ||
    (kind.value === 'pdf' && navigator.pdfViewerEnabled && !file.value?.failed),
)
const focus = () => body.value?.focus()
defineExpose({ kind, focus })
</script>

<template>
  <CardContent
    ref="body"
    v-slot="{ active }"
    class="file-body"
    :style="{ '--content-zoom': (zoom ?? 100) / 100 }"
    :data-preview-kind="kind"
    :label="filename"
    :read-only="readOnly"
    :layer="framed"
  >
    <FileContent
      ref="file"
      v-model:view="view"
      :kind="kind"
      :path="path"
      :filename="filename"
      :size="size"
      :frame-key="frameKey"
      :read-only="readOnly"
      :tabindex="!mobile && !active ? -1 : 0"
      :reading="reading"
      @binary="binary = $event"
      @reading="emit('reading', $event)"
      @step="emit('step', $event)"
      @escape="focus"
    >
      <template #default="{ download }">
        <UButton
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
      </template>
      <template #truncated="{ download }">
        <UButton variant="link" size="xs" class="shrink-0 p-0" @click="download">
          {{ t('panels.file.downloadOriginal') }}
        </UButton>
      </template>
    </FileContent>
  </CardContent>
</template>

<style scoped>
.file-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}
</style>
