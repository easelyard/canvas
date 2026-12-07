<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import { computed, ref } from 'vue'
import { useCardSurface } from '../../composables/canvas/card-surface'
import type { useRecordingControl } from '../../composables/terminal/recording-control'

// The record shortcut of a terminal's header: its icon says whether the window is recorded, red
// while it is, breathing while a recording keeps it (a dashcam only watches); its menu changes it.
// Its label names the state, as a menu button's does; the menu says what can be done.
const props = defineProps<{ control: ReturnType<typeof useRecordingControl>; mobile?: boolean }>()
const control = props.control
const trigger = ref<{ $el: HTMLElement }>()
// The card's own menu surface: one open at a time, dismissed on any card press, and a checkbox
// item that keeps its check's room.
const { open, surface } = useCardSurface({
  trigger: computed(() => trigger.value?.$el),
  mobile: () => !!props.mobile,
  items: () => control.items.value,
})
</script>

<template>
  <UDropdownMenu v-bind="surface" :items="control.items.value"
    ><UButton
      ref="trigger"
      class="terminal-record"
      :active="open"
      :icon="control.icon.value"
      :color="control.state.value ? 'error' : undefined"
      :active-color="control.state.value ? 'error' : undefined"
      :ui="{ leadingIcon: control.mode.value === 'normal' ? 'live-pulse' : undefined }"
      :title="control.label.value"
      :aria-label="control.label.value"
  /></UDropdownMenu>
</template>
