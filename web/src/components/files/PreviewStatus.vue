<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { useI18n } from 'vue-i18n'

// One box for a preview that is waiting or cannot show, wherever a file, a site or a recording
// would be: the spinner or the sentence every preview says, anything more it can say, and the way
// on it offers. Only where it sits and whether it hides what is under it differ; a caller says
// those with `overlay` and `cover` rather than by writing the look again.
defineProps<{
  /** Waiting for what it shows, rather than unable to show it. */
  loading?: boolean
  /** What it says in place of the default, as a failed read's own message. */
  message?: string
  /** Why it cannot show, on a line under the message, as a site preview's own reason. */
  description?: string
  /** What the description says in full, for a pointer. */
  descriptionTitle?: string
  /** Tries again, where trying again could succeed. */
  retry?: () => void
  /** Offers the content itself instead, under this label. */
  download?: string
  /** Lies over what it covers, rather than taking its place in the page. */
  overlay?: boolean
  /** Hides what it covers with the page's ground, as a site's frame is while it loads. */
  cover?: boolean
}>()
const emit = defineEmits<{ download: [] }>()
const { t } = useI18n()
</script>

<template>
  <div class="preview-status" :class="{ overlay, cover }" :role="loading ? 'status' : 'alert'">
    <UIcon
      v-if="loading"
      name="i-lucide-loader-circle"
      class="spinner size-3.5 shrink-0 motion-safe:animate-spin"
    />
    <span class="preview-status-words">
      <span :class="{ 'preview-status-loading': loading }">
        {{ loading ? t('common.loading') : (message ?? t('panels.preview.unavailable')) }}
      </span>
      <span v-if="description" class="preview-status-reason" :title="descriptionTitle">
        {{ description }}
      </span>
    </span>
    <UButton v-if="retry" variant="link" size="xs" @click="retry()">
      {{ t('common.retry') }}
    </UButton>
    <UButton v-if="download" variant="link" size="xs" @click="emit('download')">
      {{ download }}
    </UButton>
  </div>
</template>

<style scoped>
.preview-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  padding: 0.75rem;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
  text-align: center;
}
.preview-status:not(.overlay) {
  flex: 1;
}
.preview-status.overlay {
  position: absolute;
  inset: 0;
  z-index: 1;
}
.preview-status.cover {
  background: var(--ui-bg);
}
.preview-status-words {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 0;
}
.preview-status-reason {
  color: var(--ui-text-dimmed);
}
.preview-status-loading {
  white-space: nowrap;
}
</style>
