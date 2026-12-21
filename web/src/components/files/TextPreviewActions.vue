<script setup lang="ts">
import { vCardControl } from '../../composables/canvas/card-control'
import { computed } from 'vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import ToolTransition from '../ToolTransition.vue'

const props = defineProps<{ items: DropdownMenuItem[]; only?: string }>()
const shown = computed(() =>
  props.only ? props.items.filter((item) => item.slot === props.only) : props.items,
)
</script>

<template>
  <div
    v-card-control
    class="text-preview-actions relative flex flex-none items-center gap-0.5"
    @click.stop
  >
    <ToolTransition>
      <UButton
        v-for="item in shown"
        :key="item.slot"
        type="button"
        :icon="item.icon"
        :color="item.checked ? 'primary' : 'neutral'"
        :variant="item.checked ? 'soft' : 'ghost'"
        square
        class="text-preview-action"
        :aria-label="item.label"
        :title="item.title || item.label"
        :aria-pressed="item.type === 'checkbox' ? item.checked : undefined"
        :disabled="item.disabled"
        :loading="item.loading"
        @click="
          (event) =>
            item.type === 'checkbox'
              ? item.onUpdateChecked?.(!item.checked)
              : item.onSelect?.(event)
        "
      />
    </ToolTransition>
  </div>
</template>
