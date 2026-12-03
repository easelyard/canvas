<script setup lang="ts">
import UInputNumber from '@nuxt/ui/components/InputNumber.vue'

// A limit is typed, not stepped: one field as wide as its longest value, the dialog's own type
// scale (a phone's text-entry size would make it twice the height of every other row control),
// and its unit beside it. Enter and leaving the field are the field's own events, which the row
// turns into its save.
const props = defineProps<{ label: string; min?: number; max?: number; step?: number }>()
const value = defineModel<number>({ required: true })
const emit = defineEmits<{ blur: []; enter: [] }>()
</script>

<template>
  <div class="setting-number">
    <UInputNumber
      v-model="value"
      :min="props.min"
      :max="props.max"
      :step="props.step"
      :increment="false"
      :decrement="false"
      size="sm"
      class="w-20"
      :ui="{ base: 'text-center text-sm/4 tabular-nums' }"
      :aria-label="label"
      @blur="emit('blur')"
      @keydown.enter="emit('enter')"
    />
    <span v-if="$slots.default" class="setting-number-unit"><slot /></span>
  </div>
</template>

<style scoped>
.setting-number {
  display: flex;
  align-items: center;
  gap: 8px;
}
.setting-number-unit {
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
</style>
