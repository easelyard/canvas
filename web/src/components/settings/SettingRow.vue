<script setup lang="ts">
import { computed } from 'vue'
import UFormField from '@nuxt/ui/components/FormField.vue'

// One row of a settings dialog: its label, with a detail under it, and its control on the right,
// all on one line. A dialog too narrow for its segmented controls shows them as drop-downs; past
// that, the label ends in an ellipsis rather than wrapping or squeezing its control.
const props = defineProps<{
  label: string
  /** What the setting means or holds. */
  description?: string
  /** How the setting is doing, announced as it changes; shown in place of the description. */
  status?: string
  /** The status is a failure. */
  failed?: boolean
  /** The label is a name from the platform, not words. */
  code?: boolean
}>()
const ui = computed(() => ({
  root: 'settings-field min-w-0 items-center gap-4',
  wrapper: 'min-w-0',
  labelWrapper: 'justify-start',
  label: ['block truncate', props.code && 'font-mono font-normal text-muted'],
  container: 'shrink-0',
  description: 'text-xs',
  error: 'mt-0.5 text-xs',
}))
</script>

<template>
  <UFormField :label="label" orientation="horizontal" :ui="ui">
    <template v-if="status" #description>
      <span :role="failed ? 'alert' : 'status'" :class="{ 'text-error': failed }">
        {{ status }}
      </span>
    </template>
    <template v-else-if="description" #description>
      <span class="tabular-nums">{{ description }}</span>
    </template>
    <slot />
  </UFormField>
</template>
