<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCardContentFocus } from '../../composables/canvas/card-content-focus'
import {
  dropDownHeightBounds,
  readStoredHeight,
  storeHeight,
} from '../../utils/terminal/drop-down-height'

// What drops down over a terminal (the composer, the window's Assets): it covers the top of the
// terminal without resizing its grid, its bottom edge drags its height (near the bottom it covers
// the terminal, near the top it collapses), and that height is remembered per device and kind.
const props = defineProps<{
  /** Storage key of the remembered height. */
  storage: string
  label: string
  mobile?: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const root = ref<HTMLElement>()
const fraction = ref(readStoredHeight(props.storage))
// The drop-down is card content: while focused it owns wheel and keyboard input like a note body.
const { active: contentActive } = useCardContentFocus(root, () => false)

let drag: { pointer: number; top: number; height: number } | undefined
function resizeStart(event: PointerEvent) {
  const body = root.value?.parentElement
  if (!body || event.button !== 0) return
  const box = body.getBoundingClientRect()
  drag = { pointer: event.pointerId, top: box.top, height: box.height }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  event.preventDefault()
}
function resizeMove(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.pointer) return
  fraction.value = dropDownHeightBounds((event.clientY - drag.top) / drag.height, drag.height).value
}
function resizeEnd(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.pointer) return
  const bounds = dropDownHeightBounds((event.clientY - drag.top) / drag.height, drag.height)
  drag = undefined
  if (bounds.collapse) {
    emit('close')
    return
  }
  fraction.value = bounds.value
  storeHeight(props.storage, bounds.value)
}
function resizeKey(event: KeyboardEvent) {
  const step = event.key === 'ArrowUp' ? -0.05 : event.key === 'ArrowDown' ? 0.05 : 0
  if (!step) return
  event.preventDefault()
  const height = root.value?.parentElement?.clientHeight || 400
  fraction.value = dropDownHeightBounds(fraction.value + step, height).value
  storeHeight(props.storage, fraction.value)
}
function keydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.isComposing) return
  event.preventDefault()
  event.stopPropagation()
  emit('close')
}
defineExpose({ focus: () => root.value?.focus({ preventScroll: true }) })
</script>

<template>
  <section
    ref="root"
    class="terminal-drop-down card-content nodrag nopan nowheel"
    :data-content-active="contentActive"
    :class="{ full: fraction >= 1, mobile }"
    :style="{ height: `${fraction * 100}%` }"
    role="region"
    tabindex="-1"
    :aria-label="label"
    @pointerdown.stop
    @mousedown.stop
    @wheel.stop
    @keydown="keydown"
  >
    <slot />
    <div
      class="terminal-drop-down-handle"
      role="separator"
      aria-orientation="horizontal"
      tabindex="0"
      :aria-label="t('terminal.composer.resize')"
      :aria-valuenow="Math.round(fraction * 100)"
      :aria-valuetext="`${Math.round(fraction * 100)}%`"
      aria-valuemin="0"
      aria-valuemax="100"
      @pointerdown="resizeStart"
      @pointermove="resizeMove"
      @pointerup="resizeEnd"
      @pointercancel="resizeEnd"
      @keydown="resizeKey"
    >
      <span />
    </div>
  </section>
</template>

<style scoped>
.terminal-drop-down {
  position: absolute;
  z-index: 7;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--ui-bg-elevated);
  border-bottom: 1px solid var(--ui-border-accented);
  box-shadow: var(--float-shadow);
  color: var(--ui-text);
  font-size: var(--text-base);
  line-height: 1.5;
}
.terminal-drop-down:focus {
  outline: none;
}
.terminal-drop-down.full {
  border-bottom: 0;
  box-shadow: none;
}
.terminal-drop-down-handle:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: -2px;
}
.terminal-drop-down-handle {
  flex: 0 0 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: ns-resize;
  touch-action: none;
}
.terminal-drop-down-handle span {
  width: 36px;
  height: 4px;
  border-radius: 999px;
  background: var(--ui-color-neutral-600);
}
.mobile .terminal-drop-down-handle {
  flex-basis: 20px;
}
</style>
