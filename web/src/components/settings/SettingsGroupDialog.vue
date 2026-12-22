<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { useI18n } from 'vue-i18n'
import UModal from '../CanvasModal.vue'

// One group of a settings page, opened from the row that names it: the same rows, one level in.
// The group's fields keep their own saving; this only gives them a dialog of their own.
defineProps<{ open: boolean; title: string }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
</script>

<template>
  <UModal
    v-if="open"
    :open="true"
    :title="title"
    :ui="{ content: '[--dialog-width:28rem]' }"
    @update:open="
      (value: boolean) => {
        if (!value) emit('close')
      }
    "
  >
    <template #body>
      <div class="settings-section"><slot /></div>
    </template>
    <template #footer>
      <slot name="actions" />
      <UButton color="neutral" variant="outline" class="settings-done" @click="emit('close')">
        {{ t('common.done') }}
      </UButton>
    </template>
  </UModal>
</template>

<style scoped>
.settings-section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.75rem;
}
</style>
