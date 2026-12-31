<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import CardNotice from '../CardNotice.vue'
import UploadProgress from '../UploadProgress.vue'
import type { TerminalStatus } from '../../composables/terminal/terminal-session'

// What a terminal says about files and text on their way into it.
const { status } = defineProps<{ status: TerminalStatus; preview: boolean }>()
const emit = defineEmits<{ cancelUpload: [] }>()
const { t } = useI18n()
const uploadName = computed(() => {
  const { name = '', fileCount = 1 } = status.upload ?? {}
  return fileCount > 1 ? t('terminal.upload.files', { count: fileCount }) : name
})
const uploadLabel = computed(() => {
  const { upload } = status
  if (!upload) return ''
  if (upload.cancelling) return t('terminal.upload.cancelling')
  switch (upload.state) {
    case 'uploading':
      return `${upload.total ? Math.min(100, Math.floor((upload.transferred / upload.total) * 100)) : 0}%`
    case 'completed':
      if (upload.kind === 'send') return t('terminal.upload.sent')
      return t(`terminal.upload.${(upload.fileCount ?? 1) > 1 ? 'pathsInserted' : 'pathInserted'}`)
    case 'failed':
      return upload.error || t('terminal.upload.failed')
    default:
      return t(`terminal.upload.${upload.state}`)
  }
})
</script>

<template>
  <div v-if="status.draggingFile" class="terminal-file-drop" aria-hidden="true">
    {{ t('terminal.upload.drop') }}
  </div>
  <CardNotice v-if="status.upload?.rejected" tone="error" role="alert">
    {{ status.upload.rejected }}
  </CardNotice>
  <CardNotice v-if="status.fileReading" role="status">
    {{ t('fileTransfer.preparing') }}
  </CardNotice>
  <CardNotice v-if="status.clipboardError" role="status">
    {{ t(`terminal.clipboard.${status.clipboardError}`) }}
  </CardNotice>
  <UploadProgress
    v-if="status.upload && !status.upload.hidden"
    class="terminal-upload"
    :inert="preview || undefined"
    :aria-hidden="preview || undefined"
    :data-upload-id="status.upload.id"
    :data-upload-state="status.upload.state"
    :name="uploadName"
    :status="uploadLabel"
    :transferred="status.upload.transferred"
    :total="status.upload.total"
    :active="['waiting', 'preparing', 'uploading'].includes(status.upload.state)"
    :queued="status.upload.queued"
    :cancelling="status.upload.cancelling"
    :failed="status.upload.state === 'failed'"
    :completed="status.upload.state === 'completed'"
    @cancel="emit('cancelUpload')"
  />
</template>

<style scoped>
.terminal-file-drop {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  background: var(--scrim);
  color: var(--ui-primary);
  font-size: var(--text-sm);
}
.terminal-upload {
  position: absolute;
  z-index: 8;
  top: 0.5rem;
  left: 0.5rem;
  right: 0.5rem;
}
</style>
