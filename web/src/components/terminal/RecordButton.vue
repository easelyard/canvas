<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import { computed, ref } from 'vue'
import { useCardSurface } from '../../composables/canvas/card-surface'
import type { useLiveControl } from '../../composables/terminal/live-control'
import type { useRecordingControl } from '../../composables/terminal/recording-control'

// The record shortcut of a terminal's header: its icon says whether the window is recorded, red
// while it is, breathing while a recording keeps it (a dashcam only watches), and green while it
// is streamed live; its menu changes that. Its label names the state, as a menu button's does.
// A window is recorded or streamed, never both, so the stream's entries are only there while
// neither runs.
const props = defineProps<{
  control: ReturnType<typeof useRecordingControl>
  live?: ReturnType<typeof useLiveControl>
  mobile?: boolean
}>()
const control = props.control
// A stream is on this window, or, when no recording is, may be started from the same menu.
const live = computed(() =>
  props.live?.state.value ? props.live : control.state.value ? undefined : props.live,
)
const items = computed(() => {
  const recording = control.items.value
  if (!props.live || control.state.value) return recording
  // A stream's own entries replace the recording's while it runs: one thing at a time.
  return props.live.state.value ? props.live.items.value : [...recording, ...props.live.items.value]
})
const mode = computed(() => (live.value && props.live?.state.value ? 'live' : control.mode.value))
const icon = computed(() => (live.value ? props.live!.icon : control.icon.value))
const label = computed(() => (live.value ? props.live!.label.value : control.label.value))
const color = computed(() =>
  props.live?.state.value ? 'success' : control.state.value ? 'error' : undefined,
)
const trigger = ref<{ $el: HTMLElement }>()
// The card's own menu surface: one open at a time, dismissed on any card press.
const { open, surface } = useCardSurface({
  trigger: computed(() => trigger.value?.$el),
  mobile: () => !!props.mobile,
  items: () => items.value,
})
</script>

<template>
  <UDropdownMenu v-bind="surface" :items="items"
    ><UButton
      ref="trigger"
      class="terminal-record"
      :active="open"
      :icon="icon"
      :color="color"
      :active-color="color"
      :ui="{ leadingIcon: mode === 'normal' ? 'live-pulse' : undefined }"
      :title="label"
      :aria-label="label"
  /></UDropdownMenu>
</template>
