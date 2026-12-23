<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UFormField from '@nuxt/ui/components/FormField.vue'

// A field that says what is wrong with it once it has been left, and until it is right.
defineProps<{ label: string; problem?: string; required?: boolean }>()
const { t } = useI18n()
const left = ref(false)
</script>

<template>
  <UFormField
    :label="label"
    :required="required"
    :error="left && !!problem"
    @focusout="left = true"
  >
    <slot />
    <template #error>
      <span role="alert">{{ problem && t(problem) }}</span>
    </template>
  </UFormField>
</template>
