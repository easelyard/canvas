<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import CardNotice from '../CardNotice.vue'
import UploadProgress from '../UploadProgress.vue'
import type { TerminalStatus } from '../../composables/terminal/terminal-session'

// What a terminal says about files and text on their way into it.
const { status } = defineProps<{ status: TerminalStatus; preview: boolean }>()
const emit = defineEmits<{ cancelUpload: []; retryUpload: []; skipUpload: [] }>()
const { t } = useI18n()
const uploadLabel = computed(() => {
  const { upload } = status
  if (!upload) return ''
  switch (upload.state) {
    case 'uploading':
      return upload.total
        ? `${Math.min(100, Math.floor((upload.transferred / upload.total) * 100))}%`
        : t('terminal.upload.uploading')
    case 'pasting':
      return t('terminal.upload.pasting')
    case 'failed':
      return upload.error || t('terminal.upload.failed')
    default:
      return t('terminal.upload.waiting')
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
    v-if="status.upload"
    class="terminal-upload"
    :inert="preview || undefined"
    :aria-hidden="preview || undefined"
    :data-upload-state="status.upload.state"
    :name="status.upload.name"
    :status="uploadLabel"
    :transferred="status.upload.transferred"
    :total="status.upload.total"
    :active="status.upload.state !== 'failed'"
    :queued="status.upload.queued || undefined"
    :failed="status.upload.state === 'failed'"
    :retryable="status.upload.retryable"
    @cancel="emit('cancelUpload')"
    @retry="emit('retryUpload')"
    @skip="emit('skipUpload')"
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
/* What dropped down over the terminal stays readable; a full one keeps its buttons free too. */
.terminal-drop-down ~ .terminal-upload {
  top: auto;
  bottom: 0.5rem;
}
.terminal-drop-down.full ~ .terminal-upload {
  bottom: 4rem;
}
</style>
