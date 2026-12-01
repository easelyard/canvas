<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import type { useRecordingControl } from '../../composables/terminal/recording-control'

// The record shortcut of a terminal's header: its icon says whether the window is recorded, red
// while it is, breathing while a recording keeps it (a dashcam only watches); its menu changes it.
// Its label names the state, as a menu button's does; the menu says what can be done.
const props = defineProps<{ control: ReturnType<typeof useRecordingControl> }>()
const control = props.control
</script>

<template>
  <UDropdownMenu :items="control.items.value" :content="{ align: 'end' }"
    ><UButton
      class="terminal-record"
      :icon="control.icon.value"
      :color="control.state.value ? 'error' : undefined"
      :ui="{ leadingIcon: control.mode.value === 'normal' ? 'live-pulse' : undefined }"
      :title="control.label.value"
      :aria-label="control.label.value"
  /></UDropdownMenu>
</template>
