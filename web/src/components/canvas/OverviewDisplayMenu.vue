<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UChip from '@nuxt/ui/components/Chip.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import { useOverviewMenu } from '../../composables/canvas/overview-menu'
import { onlyOnCanvas, usePointerDismiss } from '../../composables/pointer-dismiss'
import { useViewStore } from '../../stores/view'
import { useShellStore } from '../../stores/shell'

// Which windows Overview lists (filters) and how it lays them out (arrangement).
// Only filters hide windows, so only they mark the trigger.
const { t } = useI18n()
const view = useViewStore()
const items = useOverviewMenu()
const open = useShellStore().menuModel('display')
const trigger = useTemplateRef('trigger')
const dismiss = usePointerDismiss(open, trigger, onlyOnCanvas)
</script>

<template>
  <UDropdownMenu
    v-model:open="open"
    :modal="false"
    :items="items"
    :content="{ align: 'end', ...dismiss }"
    :ui="{ content: 'overview-display-menu w-48' }"
  >
    <UButton
      ref="trigger"
      class="overview-display-trigger relative"
      :active="open"
      :class="{ active: view.filtered }"
      icon="i-lucide-list-filter"
      color="neutral"
      :variant="view.filtered ? 'soft' : 'ghost'"
      size="sm"
      :title="t('app.filterSort')"
      :aria-label="t('app.overviewFilterSort')"
    >
      <template v-if="view.filtered" #trailing>
        <UChip standalone inset size="sm" class="absolute right-1 top-1" />
      </template>
    </UButton>
    <template #item-leading="{ item }">
      <component :is="item.icon" v-if="item.icon" />
      <span v-else class="w-3 flex-none" aria-hidden="true" />
    </template>
  </UDropdownMenu>
</template>
