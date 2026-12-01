<script setup lang="ts">
import UBadge from '@nuxt/ui/components/Badge.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UFieldGroup from '@nuxt/ui/components/FieldGroup.vue'
import { vCardControl } from '../../composables/canvas/card-control'

// What a card's header tells every viewer of its state now, with the one action that ends it, if
// any. Every chip has one look: the header's small control size and radius, and a semantic colour,
// error for recording, warning for a hold by someone else, neutral for a person's own mark; only
// recording is solid, since it warns that what anyone types is kept. On a touch header a chip
// shows its icon alone and keeps its words for its title and assistive technology, and its action
// takes the 44px target every control of a touch header has (CardHeaderActions).
defineProps<{
  icon: string
  label: string
  color: 'error' | 'warning' | 'neutral'
  compact?: boolean
  action?: { label: string; onSelect: () => void }
}>()
</script>

<template>
  <UFieldGroup v-card-control class="header-chip">
    <!-- A badge and a button of one text size: Nuxt UI's md badge is its xs button's size. -->
    <UBadge
      :color="color"
      :variant="color === 'error' ? 'solid' : 'soft'"
      size="md"
      :icon="icon"
      :label="compact ? undefined : label"
      :title="label"
      :aria-label="label"
      role="status"
      :ui="{ base: 'min-w-0', label: 'truncate' }"
    />
    <UButton
      v-if="action"
      :color="color"
      variant="soft"
      size="xs"
      :class="compact ? 'min-w-[44px] min-h-[44px] flex-none justify-center' : 'shrink-0'"
      :label="action.label"
      @click="action.onSelect"
    />
  </UFieldGroup>
</template>

<style scoped>
.header-chip {
  flex: 0 1 auto;
  min-width: 0;
}
</style>
