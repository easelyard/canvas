<script setup lang="ts">
import { useToast } from '@nuxt/ui/composables/useToast'
import { installNotices } from '../composables/notify'
import { useToastGuard } from '../composables/toast-guard'

// Lives below UApp so toasts are added with the toaster's own capacity.
installNotices(useToast().add)
useToastGuard()
</script>

<template><span hidden /></template>
