<script setup lang="ts">
import { until } from '@vueuse/core'
import { useToast } from '@nuxt/ui/composables/useToast'
import { installNotices } from '../composables/notify'
import { useToastGuard } from '../composables/toast-guard'

// Lives below UApp so toasts are added with the toaster's own capacity.
const { toasts, add } = useToast()
installNotices(async (notice) => {
  // Nuxt UI takes a closed toast away by its id, and would take one shown under that id meanwhile.
  await until(() =>
    toasts.value.some((toast) => toast.id === notice.id && toast.open === false),
  ).toBe(false)
  add(notice)
})
useToastGuard()
</script>

<template><span hidden /></template>
