<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { useI18n } from 'vue-i18n'
import CardNotice from '../CardNotice.vue'

// Tells every viewer who can act that a recording is about to stop at its cap.
const emit = defineEmits<{ unlimited: [] }>()
const { t } = useI18n()
</script>

<template>
  <CardNotice role="status">
    {{ t('terminal.recording.nearCap') }}
    <UButton
      color="error"
      variant="soft"
      size="xs"
      icon="i-lucide-infinity"
      :label="t('terminal.recording.unlimited')"
      @click="emit('unlimited')"
    />
  </CardNotice>
</template>
