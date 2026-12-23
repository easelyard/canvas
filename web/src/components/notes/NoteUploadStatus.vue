<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { NoteUpload } from '../../composables/notes/note-uploads'
import UploadProgress from '../UploadProgress.vue'

const props = defineProps<{ upload: NoteUpload }>()
const { t } = useI18n()
const name = computed(() =>
  props.upload.fileCount > 1
    ? t('terminal.upload.files', { count: props.upload.fileCount })
    : props.upload.name,
)
const status = computed(() => {
  const { transferred, total } = props.upload
  return total && transferred < total
    ? `${Math.floor((transferred / total) * 100)}%`
    : t('panels.file.adding')
})
</script>

<template>
  <UploadProgress
    class="note-upload-status"
    :name="name"
    :status="status"
    :transferred="upload.transferred"
    :total="upload.total"
    active
    @cancel="upload.controller.abort()"
  />
</template>

<style scoped>
.note-upload-status {
  position: absolute;
  left: 0.5rem;
  right: 0.5rem;
  bottom: 0.5rem;
}
</style>
