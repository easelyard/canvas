<script setup lang="ts">
import { computed } from 'vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UChip from '@nuxt/ui/components/Chip.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import { menuUiFor } from '../../composables/canvas/card-surface'
import type { FeatureHeaderMenu } from '../../composables/feature/feature-header'
import { useShellStore } from '../../stores/shell'

// One of a Feature page's icon menus in the header.
const props = defineProps<{ menu: FeatureHeaderMenu }>()
const open = useShellStore().menuModel(`feature:${props.menu.key}`)
const ui = computed(() => menuUiFor(undefined, props.menu.items))
</script>

<template>
  <UDropdownMenu
    v-model:open="open"
    :modal="false"
    :items="menu.items"
    :content="{ align: 'end' }"
    :ui="ui"
  >
    <UButton
      class="relative"
      :active="open"
      :icon="menu.icon"
      color="neutral"
      :variant="menu.active ? 'soft' : 'ghost'"
      size="sm"
      :title="menu.label"
      :aria-label="menu.label"
    >
      <template v-if="menu.active" #trailing>
        <UChip standalone inset size="sm" class="absolute right-1 top-1" />
      </template>
    </UButton>
  </UDropdownMenu>
</template>
