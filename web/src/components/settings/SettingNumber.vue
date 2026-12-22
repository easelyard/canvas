<script setup lang="ts">
import UInputNumber from '@nuxt/ui/components/InputNumber.vue'

// Enter ends the edit. Only blur commits, including after stepping with the arrow keys.
defineProps<{ label: string; min: number; max: number }>()
const value = defineModel<number | undefined>({ required: true })
const emit = defineEmits<{ blur: [] }>()
function finish(event: KeyboardEvent) {
  if (event.isComposing || !(event.target instanceof HTMLInputElement)) return
  event.stopPropagation()
  event.target.blur()
}
</script>

<template>
  <div class="setting-number" @keydown.enter.capture="finish">
    <UInputNumber
      v-model.optional="value"
      :min="min"
      :max="max"
      disable-wheel-change
      :increment="false"
      :decrement="false"
      size="sm"
      class="w-20"
      :ui="{ base: 'text-center text-sm/4 tabular-nums' }"
      :aria-label="label"
      @blur="emit('blur')"
    />
    <span v-if="$slots.default" class="setting-number-unit"><slot /></span>
  </div>
</template>

<style scoped>
.setting-number {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.setting-number-unit {
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
</style>
