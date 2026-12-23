<script setup lang="ts">
import UAvatar from '@nuxt/ui/components/Avatar.vue'
import UChip from '@nuxt/ui/components/Chip.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'

defineProps<{ avatar: { src: string; alt: string }; away: boolean; mobile?: boolean }>()
</script>

<template>
  <UChip
    :show="away"
    position="bottom-right"
    inset
    :size="mobile ? '3xl' : 'xl'"
    :ui="{ base: 'bg-default text-muted translate-x-1/6 translate-y-1/6' }"
  >
    <UAvatar v-bind="avatar" :size="mobile ? 'md' : 'xs'" />
    <template #content><UIcon name="i-lucide-clock-3" class="size-full" /></template>
  </UChip>
</template>
