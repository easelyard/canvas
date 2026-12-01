<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import type { useRecordingControl } from '../../composables/terminal/recording-control'

// The record shortcut of a terminal's header: its icon says whether the window is recorded, red
// while it is, breathing while a recording keeps it (a dashcam only watches); its menu changes it.
const props = defineProps<{ control: ReturnType<typeof useRecordingControl> }>()
const control = props.control
</script>

<template>
  <UDropdownMenu :items="control.items.value" :content="{ align: 'end' }"
    ><UButton
      class="terminal-record"
      :color="control.state.value ? 'error' : undefined"
      :title="control.label.value"
      :aria-label="control.label.value"
      :aria-pressed="!!control.state.value"
      ><template #leading
        ><UIcon
          :name="control.icon.value"
          class="size-5"
          :data-status-pulse="control.mode.value === 'normal'" /></template></UButton
  ></UDropdownMenu>
</template>
