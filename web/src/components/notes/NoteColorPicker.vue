<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import type { NoteColor } from '../../api/types'
import { vCardControl } from '../../composables/canvas/card-control'
import { useCardSurface } from '../../composables/canvas/card-surface'
import { noteColor } from '../../utils/status'

const props = defineProps<{
  color: NoteColor
  disabled: boolean
  mobile: boolean
  focused: boolean
}>()
const emit = defineEmits<{ pick: [color: NoteColor] }>()
const { t } = useI18n()
const colors: NoteColor[] = ['yellow', 'blue', 'green', 'pink', 'neutral']
const trigger = useTemplateRef('trigger')
// Below the header's start, so the open picker never covers the title.
const { open, surface } = useCardSurface({
  trigger,
  mobile: () => props.mobile,
  content: { side: 'bottom', align: 'start', sideOffset: 6 },
})
function pick(color: NoteColor) {
  emit('pick', color)
  open.value = false
}
</script>

<template>
  <UPopover v-bind="surface" :ui="{ content: 'p-1' }">
    <UButton
      ref="trigger"
      v-card-control
      :disabled="disabled"
      color="neutral"
      variant="ghost"
      :size="mobile && focused ? 'xl' : 'md'"
      square
      class="note-color-trigger"
      :class="mobile && focused && 'touch-target'"
      :active="open"
      active-color="primary"
      active-variant="soft"
      :title="t('panels.note.color')"
      :aria-label="t('panels.note.color')"
      @click.stop
    >
      <span class="grid size-5 place-items-center">
        <span
          class="note-color-dot size-2.5 rounded-full ring ring-scene"
          :style="{ background: noteColor(color) }"
        />
      </span>
    </UButton>
    <template #content>
      <div
        class="flex items-center gap-0.5"
        role="group"
        :aria-label="t('panels.note.color')"
        @pointerdown.stop
      >
        <UButton
          v-for="item in colors"
          :key="item"
          color="neutral"
          variant="ghost"
          active-variant="soft"
          :size="mobile ? 'xl' : 'md'"
          square
          :class="mobile && 'touch-target'"
          :active="color === item"
          :aria-label="t(`panels.note.colors.${item}`)"
          :title="t(`panels.note.colors.${item}`)"
          :aria-pressed="color === item"
          @click="pick(item)"
        >
          <span class="size-3.5 rounded-full" :style="{ background: noteColor(item) }" />
        </UButton>
      </div>
    </template>
  </UPopover>
</template>
