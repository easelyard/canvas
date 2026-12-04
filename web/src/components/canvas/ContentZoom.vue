<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import { contentZoomLimits } from '../../composables/canvas/content-zoom'
import { useCardSurface } from '../../composables/canvas/card-surface'
import ZoomStepper from '../ZoomStepper.vue'
import type { ZoomReset } from '../../composables/canvas/content-zoom-menu'

const props = defineProps<{ label: string; mobile?: boolean; disabled?: boolean } & ZoomReset>()
const zoom = defineModel<number>({ required: true })
const { n } = useI18n()
const trigger = ref<{ $el: HTMLElement }>(),
  pointer = ref(false)
const percentage = computed(() => n(zoom.value / 100, { style: 'percent' }))
// A zoom opened by pointer never moves focus: the terminal keeps it, and so does the IME.
const { open, content } = useCardSurface({
  trigger: computed(() => trigger.value?.$el),
  mobile: () => !!props.mobile,
  content: { side: 'bottom', align: 'end', sideOffset: 6, collisionPadding: 8 },
  keepFocus: () => pointer.value,
})
</script>

<template>
  <UPopover v-model:open="open" :content="content" :ui="{ content: 'p-1' }">
    <UButton
      ref="trigger"
      class="content-zoom-trigger tabular-nums"
      :icon="mobile ? 'i-lucide-zoom-in' : undefined"
      :label="mobile ? undefined : percentage"
      :active="open"
      data-preserve-content-focus
      :title="label"
      :aria-label="label"
      :aria-expanded="open"
      @pointerdown.prevent="pointer = true"
      @keydown="pointer = false"
    />
    <template #content
      ><ZoomStepper
        v-model="zoom"
        class="content-zoom-controls"
        data-preserve-content-focus
        :range="contentZoomLimits"
        :label="label"
        :reset-label="resetLabel"
        :mobile="mobile"
        :disabled="disabled"
        @pointerdown.stop
        @keydown="pointer = false"
        @reset="reset ? reset() : (zoom = 100)"
    /></template>
  </UPopover>
</template>
