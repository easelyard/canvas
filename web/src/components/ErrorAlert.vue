<script setup lang="ts">
import UAlert from '@nuxt/ui/components/Alert.vue'

// Why the action beside it failed; nothing while there is no message.
defineProps<{ message?: string }>()
</script>

<template>
  <UAlert
    v-if="message"
    color="error"
    variant="subtle"
    :title="message"
    role="alert"
    class="[overflow-wrap:anywhere]"
  />
</template>
