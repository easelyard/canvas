<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import { computed, useTemplateRef } from 'vue'
import { useCardSurface } from '../../composables/canvas/card-surface'
import type { useRecordingControl } from '../../composables/terminal/recording-control'

// The recording control of a terminal's header: what the window records or streams right now, and
// the menu that changes it. One control, four states: its icon alone says which — idle, a
// recording, a dashcam, a live stream — every active one red, its icon blinking like a camera's
// record lamp. Its label names the state, as a menu button's does.
const props = defineProps<{
  control: ReturnType<typeof useRecordingControl>
  mobile?: boolean
}>()
const control = props.control
const active = computed(() => control.kind.value !== 'idle')
const trigger = useTemplateRef('trigger')
// The card's own menu surface: one open at a time, dismissed on any card press.
const { open, surface } = useCardSurface({
  trigger,
  mobile: () => !!props.mobile,
  items: () => control.items.value,
})
</script>

<template>
  <UDropdownMenu v-bind="surface" :items="control.items.value">
    <UButton
      ref="trigger"
      class="terminal-record"
      :active="open"
      :icon="control.icon.value"
      :color="active ? 'error' : undefined"
      :active-color="active ? 'error' : undefined"
      :ui="{ leadingIcon: active ? 'recording-lamp' : undefined }"
      :title="control.label.value"
      :aria-label="control.label.value"
    />
  </UDropdownMenu>
</template>

<!-- Unscoped: the icon is the button's element. -->
<style>
/* The icon while the window is recorded or streamed: a camera's record lamp,
   mostly lit with short dips rather than breathing, on a steady red ground. */
@media (prefers-reduced-motion: no-preference) {
  .recording-lamp {
    animation: recording-lamp 1.8s ease-in-out infinite;
  }
}
@keyframes recording-lamp {
  0%,
  58% {
    opacity: 1;
  }
  72%,
  86% {
    opacity: 0.25;
  }
  100% {
    opacity: 1;
  }
}
</style>
