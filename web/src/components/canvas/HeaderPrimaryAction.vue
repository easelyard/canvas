<script setup lang="ts">
import { computed, watch } from 'vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import type { HeaderPrimaryAction } from '../../composables/feature/feature-header'
import { useShellStore } from '../../stores/shell'

// The header's one leading action, labelled where there is room; `compact` shows only its icon.
const props = defineProps<{ action: HeaderPrimaryAction; compact?: boolean }>()
const open = useShellStore().menuModel('create')
// A menu that stops being usable closes, and does not open by itself once it is usable again.
watch(
  () => props.action.disabled,
  (disabled) => {
    if (disabled) open.value = false
  },
)
const button = computed(() => {
  const { icon, label, disabled } = props.action
  return {
    icon,
    disabled,
    title: label,
    'aria-label': label,
    size: 'sm' as const,
    ...(props.compact
      ? { color: 'neutral' as const, variant: 'ghost' as const }
      : { label, ui: { label: '@max-[38.75rem]/header:hidden' } }),
  }
})
</script>

<template>
  <UDropdownMenu
    v-if="action.kind === 'menu'"
    v-model:open="open"
    :modal="false"
    :disabled="action.disabled"
    :items="action.items"
    :content="{ align: 'end' }"
  >
    <UButton
      v-bind="button"
      :active="open"
      :active-color="compact ? undefined : 'primary'"
      :active-variant="compact ? undefined : 'soft'"
    />
  </UDropdownMenu>
  <UButton v-else v-bind="button" @click="action.onClick()" />
</template>
