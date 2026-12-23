<script setup lang="ts">
import { computed } from 'vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import { settingsField } from '../../utils/settings/settings-field'

// One row of a settings dialog: its label, with a detail under it, and its control on the right.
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
const ui = computed(() =>
  props.code
    ? { ...settingsField, label: `${settingsField.label} font-mono font-normal text-muted` }
    : settingsField,
)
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
