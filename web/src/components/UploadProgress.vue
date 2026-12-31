<script setup lang="ts">
import { vCardControl } from '../composables/canvas/card-control'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import ProgressTrack from './ProgressTrack.vue'

const { total, transferred } = defineProps<{
  name: string
  status: string
  transferred?: number
  total?: number
  active?: boolean
  queued?: number
  cancelling?: boolean
  failed?: boolean
}>()
const emit = defineEmits<{ cancel: [] }>()
const { t } = useI18n()
const ratio = computed(() => (total ? (transferred || 0) / total : null))
</script>

<template>
  <div v-card-control class="file-transfer-progress" :class="{ 'upload-failed': failed }">
    <div class="file-transfer-row">
      <span v-if="name || $slots.default" class="file-transfer-name" :title="name">
        <span v-if="name">{{ name }}</span>
        <slot />
      </span>
      <small v-if="queued">+{{ queued }}</small>
      <span
        class="file-transfer-status"
        :class="{ 'file-transfer-message': !name }"
        :role="failed ? 'alert' : 'status'"
      >
        {{ status }}
      </span>
      <UButton
        color="neutral"
        variant="ghost"
        size="sm"
        class="shrink-0 rounded-sm text-muted"
        icon="i-lucide-x"
        :aria-label="active ? t('terminal.upload.cancel') : t('terminal.upload.close')"
        :title="active ? t('terminal.upload.cancel') : t('terminal.upload.close')"
        :disabled="cancelling"
        @pointerdown.prevent
        @click.stop="emit('cancel')"
      />
    </div>
    <ProgressTrack
      v-if="active"
      class="file-transfer-bar"
      size="sm"
      :value="ratio"
      :label="t('terminal.upload.progress')"
      :paused="cancelling"
    />
  </div>
</template>

<style scoped>
.file-transfer-progress {
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--ui-border-accented);
  border-radius: var(--ui-radius);
  background: var(--ui-bg-elevated);
  color: var(--ui-text-toned);
  box-shadow: var(--float-shadow);
  font-size: var(--text-xs);
}
.file-transfer-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.file-transfer-name {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.file-transfer-status {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  max-width: 60%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.file-transfer-message {
  flex: 1;
  max-width: none;
}
.file-transfer-row > small {
  color: var(--ui-text-dimmed);
  font-size: var(--text-xs);
}
.file-transfer-bar {
  margin-top: 0.375rem;
}
.upload-failed .file-transfer-status {
  color: var(--ui-error);
}
</style>
