<script setup lang="ts">
import UAlert from '@nuxt/ui/components/Alert.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ApiError } from '../../api/api'

// A list that could not be read: what failed, and the one control that asks again. The list it
// stood in keeps what it showed; this sits above it, quiet enough to live with.
const { message, error: failure } = defineProps<{
  error?: unknown
  /** What failed, when the reason is already a sentence in the page's language. */
  message?: string
  compact?: boolean
}>()
const emit = defineEmits<{ retry: [] }>()
const { t } = useI18n()
const detail = computed(() => {
  if (message) return message
  const error = failure
  // A browser's own network message is English, and says less than the page's word for it.
  if (typeof error === 'string' && error) return error
  if (error instanceof ApiError) return error.message
  return t('app.loadFailed')
})
</script>

<template>
  <div class="feature-failure" :class="{ compact }">
    <UAlert
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      orientation="horizontal"
      :title="detail"
      role="alert"
    >
      <template #actions>
        <UButton
          color="error"
          variant="soft"
          size="xs"
          :label="t('common.retry')"
          @click="emit('retry')"
        />
      </template>
    </UAlert>
  </div>
</template>

<style scoped>
.feature-failure {
  padding: 0.75rem var(--feature-page-gutter, 1rem);
}
.feature-failure.compact {
  padding-block: 0.5rem;
}
</style>
