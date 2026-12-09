<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'

// The one control that steps through a folder's files where one of them shows: ‹ 3 / 12 ›, in a
// preview's header and under a card's file alike. It stops at either end rather than wrapping, so
// the count always says where it is.
const props = defineProps<{
  /** The file shown, counted from 0 among `count`. */
  position: number
  count: number
  /** A touch target for each button. */
  mobile?: boolean
  /** The small buttons of a card. */
  small?: boolean
}>()
const emit = defineEmits<{ step: [offset: -1 | 1] }>()
const { t, n } = useI18n()
const button = computed(() => ({
  color: 'neutral' as const,
  variant: 'ghost' as const,
  square: true,
  size: props.mobile ? ('xl' as const) : props.small ? ('xs' as const) : ('md' as const),
  class: props.mobile ? 'min-w-[44px] min-h-[44px] justify-center' : '',
}))
</script>

<template>
  <div class="file-stepper" role="group" :aria-label="t('assets.files', count)">
    <UButton
      v-bind="button"
      icon="i-lucide-chevron-left"
      :disabled="position <= 0"
      :aria-label="t('assets.previous')"
      :title="t('assets.previous')"
      @pointerdown.prevent
      @click="emit('step', -1)"
    />
    <span class="file-stepper-count" :class="{ small }" aria-live="polite">
      {{ n(position + 1) }} / {{ n(count) }}
    </span>
    <UButton
      v-bind="button"
      icon="i-lucide-chevron-right"
      :disabled="position >= count - 1"
      :aria-label="t('assets.next')"
      :title="t('assets.next')"
      @pointerdown.prevent
      @click="emit('step', 1)"
    />
  </div>
</template>

<style scoped>
.file-stepper {
  display: flex;
  flex: none;
  align-items: center;
  gap: 2px;
}
.file-stepper-count {
  min-width: 3.5em;
  text-align: center;
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.file-stepper-count.small {
  font-size: var(--text-xs);
}
</style>
