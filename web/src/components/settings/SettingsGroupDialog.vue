<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UModal from '../CanvasModal.vue'

// One group of settings, opened from the row that names it. Its rows save themselves.
defineProps<{ title: string }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
</script>

<template>
  <UModal
    :open="true"
    :title="title"
    :ui="{ content: '[--dialog-width:28rem]' }"
    @update:open="(open) => open || emit('close')"
  >
    <template #body>
      <div class="settings-section grid grid-cols-1 gap-3"><slot /></div>
    </template>
    <template #footer>
      <slot name="actions" />
      <UButton color="neutral" variant="outline" class="settings-done" @click="emit('close')">
        {{ t('common.done') }}
      </UButton>
    </template>
  </UModal>
</template>
